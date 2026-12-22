import { createHash, randomUUID } from "node:crypto";
import pool from "../../config/db.js";
import { getRuntimeEnvironment } from "../../config/env.js";
import ApiError from "../../utils/ApiError.js";
import {
  unavailable,
  conflict,
  invalid,
  notConfigured,
} from "./payment.errors.js";
import {
  assertIdempotencyPayloadMatches,
  hashIdempotencyPayload,
  validateIdempotencyKey,
} from "./paymentIdempotency.js";
import { activePayoutReservationPaise } from "./payout/payoutWallet.js";
import {
  readPayoutEligibility,
  requirePayoutEligibility,
  recordPayoutEligibility,
  verifyEligibilityProof,
  grantPayoutEligibility,
  revokePayoutEligibility,
} from "./payout/payoutEligibility.js";
import {
  payoutId,
  payoutPaise,
  quoteCredentials,
  payoutQuoteFingerprint,
  safeBeneficiary,
  currentPayoutTerms,
  checkPayoutVelocity,
} from "./payout/payoutTerms.js";
import {
  createAccountVerification,
  LOCAL_BANK_DESTINATION,
} from "./payout/accountVerification.js";
import {
  createDmtCustomerRepository,
  DMT_PREPARATION,
} from "./payout/dmtCustomer.js";
import { currentRecipientEvidence } from "./payout/recipientAccess.js";
import { decryptAccountNumber, fingerprintPayoutRecovery } from "../kyc/bank-details/bankAccountEncryption.js";
import { requireFinancialKyc } from "../kyc/financialEligibility.js";
import {
  validateDmtDispatchDetails,
  encryptDmtDispatchDetails,
  decryptDmtDispatchDetails,
} from "./payout/dmtDispatchDetails.js";

const PAYMENT_SELECT = `SELECT * FROM payment_transactions`;
const PAYOUT_SELECT = `SELECT CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS user_id, CAST(beneficiary_id AS CHAR) AS beneficiary_id, request_id, idempotency_payload_hash,
  CAST(amount_paise AS CHAR) AS amount_paise, CAST(total_debit_paise AS CHAR) AS total_debit_paise,
  quote_id, currency, status, reconciliation_required, provider_reference, provider_utr
  FROM payouts`;
const JSON_FIELDS = [
  "configuration_snapshot",
  "charges_snapshot",
  "gateway_response",
];

function createMysqlPaymentRepository(
  db = pool,
  {
    verifyPayoutClearingEvidence,
    payoutPolicy,
    accountVerificationQuoteTtlSeconds,
    accountVerificationExecution,
  } = {},
) {
  db = guardDatabaseErrors(db);
  async function transaction(work, lockedConnection = null) {
    const connection = lockedConnection ?? await db.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        /* Preserve the original failure. */
      }
      throw error;
    } finally {
      if (!lockedConnection) connection.release();
    }
  }

  async function getPaymentForScope(
    connection,
    { userId, operation, idempotencyKey },
    lock = false,
  ) {
    const [rows] = await connection.execute(
      `${PAYMENT_SELECT} WHERE user_id = ? AND operation = ? AND idempotency_key = ?${lock ? " FOR UPDATE" : ""}`,
      [userId, operation, idempotencyKey],
    );
    return mapPayment(rows[0]);
  }

  async function insertPayment(
    connection,
    data,
    { gatewayFallback = null } = {},
  ) {
    const charges = data.charges || {};
    const values = [
      data.user_id,
      data.initiator_user_id || data.user_id,
      data.customer_user_id || null,
      data.operation,
      data.gateway || gatewayFallback,
      data.request_id,
      data.gateway_order_id || null,
      data.txn_id || null,
      data.idempotency_key,
      data.idempotency_payload_hash,
      data.amount_paise ?? null,
      data.currency || "INR",
      data.status || "PENDING",
      data.initiation_status_code || null,
      data.settlement_status ||
        (data.operation === "ADD_MONEY_DIAMOND_4"
          ? "UNCONFIRMED"
          : "NOT_APPLICABLE"),
      data.intended_settlement_mode || "NOT_APPLICABLE",
      data.settlement_amount_paise || null,
      charges.serviceChargePaise || "0",
      charges.instantChargePaise || "0",
      data.payment_url || null,
      data.payment_mode || null,
      data.utr || null,
      data.provider_reference || null,
      data.scheme_id || null,
      data.scheme_configuration_id || null,
      data.service_code || null,
      data.operator || data.operator_code || null,
      jsonParam(data.configuration_snapshot),
      jsonParam(charges),
      jsonParam(data.gateway_response),
      Boolean(data.reconciliation_required),
    ];
    const [result] = await connection.execute(
      `INSERT INTO payment_transactions
       (user_id, initiator_user_id, customer_user_id, operation, gateway, request_id, gateway_order_id, txn_id,
        idempotency_key, idempotency_payload_hash, amount_paise, currency, status, initiation_status_code,
        settlement_status, intended_settlement_mode, settlement_amount_paise, service_charge_paise,
        instant_charge_paise, payment_url, payment_mode, utr, provider_reference, scheme_id,
        scheme_configuration_id, service_code, operator_code, configuration_snapshot,
        charges_snapshot, gateway_response, reconciliation_required)
       VALUES (${values.map(() => "?").join(", ")})`,
      values,
    );
    const [rows] = await connection.execute(`${PAYMENT_SELECT} WHERE id = ?`, [
      result.insertId,
    ]);
    return mapPayment(rows[0]);
  }

  async function persistUniquePayment(data, options) {
    return transaction(async (connection) => {
      try {
        const stored = await insertPayment(connection, data, options);
        return { created: true, transaction: stored };
      } catch (error) {
        if (error.code !== "ER_DUP_ENTRY") throw error;
        const stored = await getPaymentForScope(
          connection,
          {
            userId: data.user_id,
            operation: data.operation,
            idempotencyKey: data.idempotency_key,
          },
          true,
        );
        if (!stored) throw error; // For example, a request_id collision, not an idempotency replay.
        return { created: false, transaction: stored };
      }
    });
  }

  async function patchPayment(requestId, patch, operation = null) {
    const allowed = new Map([
      ["gateway_order_id", "gateway_order_id"],
      ["txn_id", "txn_id"],
      ["payment_url", "payment_url"],
      ["initiation_status_code", "initiation_status_code"],
      ["status", "status"],
      ["settlement_status", "settlement_status"],
      ["settlement_amount_paise", "settlement_amount_paise"],
      ["payment_mode", "payment_mode"],
      ["utr", "utr"],
      ["provider_reference", "provider_reference"],
      ["reconciliation_required", "reconciliation_required"],
    ]);
    const entries = Object.entries(patch).filter(([key]) => allowed.has(key));
    if (patch.gateway_response !== undefined)
      entries.push(["gateway_response", patch.gateway_response]);
    if (entries.length === 0) return null;
    const set = entries
      .map(([key]) => `\`${allowed.get(key) || key}\` = ?`)
      .join(", ");
    const values = entries.map(([key, value]) =>
      key === "gateway_response" ? jsonParam(value) : value,
    );
    const params = [...values, requestId];
    let where = "request_id = ?";
    if (operation) {
      where += " AND operation = ?";
      params.push(operation);
    }
    await db.execute(
      `UPDATE payment_transactions SET ${set} WHERE ${where}`,
      params,
    );
    const [rows] = await db.execute(
      `${PAYMENT_SELECT} WHERE request_id = ?${operation ? " AND operation = ?" : ""} LIMIT 1`,
      operation ? [requestId, operation] : [requestId],
    );
    return mapPayment(rows[0]);
  }

  async function persistProductChild({
    transactionData,
    gatewayFallback,
    childSql,
    childValues,
    selectSql,
    selectValues,
    resultKey,
  }) {
    return transaction(async (connection) => {
      try {
        const stored = await insertPayment(connection, transactionData, {
          gatewayFallback,
        });
        await connection.execute(childSql, [stored.id, ...childValues]);
        return { created: true, [resultKey]: stored };
      } catch (error) {
        if (error.code !== "ER_DUP_ENTRY") throw error;
        const [rows] = await connection.execute(selectSql, selectValues);
        if (!rows[0]) throw error;
        return { created: false, [resultKey]: mapPayment(rows[0]) };
      }
    });
  }

  return Object.freeze({
    ...createDmtCustomerRepository({ transaction }),
    ...createAccountVerification({
      db,
      transaction,
      quoteTtlSeconds: accountVerificationQuoteTtlSeconds,
      execution: accountVerificationExecution,
    }),
    async findAddMoneyCallbackContext(requestId) {
      const [rows] = await db.execute(
        `SELECT p.id, p.request_id, p.user_id, p.gateway_code, p.provider_order_id, p.payable_amount_paise, p.status,
                g.callback_auth_confirmed AS callbackAuthConfirmed
           FROM payment_transactions p
           JOIN payment_gateway_configs g ON g.gateway_code = p.gateway_code
          WHERE p.request_id = ? LIMIT 1`,
        [requestId],
      );
      if (!rows[0]) return null;
      return {
        ...rows[0],
        callbackAuthConfirmed: Number(rows[0].callbackAuthConfirmed) === 1,
      };
    },
    async recordAddMoneyCallbackEvent(event) {
      try {
        const [result] = await db.execute(
          `INSERT INTO payment_callback_events
             (payment_id, gateway_code, event_fingerprint, authentication_verified, processing_status,
              provider_request_id, provider_order_id, payload, processed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? IN ('REJECTED_AUTH', 'REJECTED_PAYLOAD') THEN UTC_TIMESTAMP(3) ELSE NULL END)`,
          [
            event.transactionId,
            event.gatewayCode,
            event.fingerprint,
            event.authenticationVerified ? 1 : 0,
            event.processingStatus,
            event.requestId,
            event.orderId,
            jsonParam(event.payload),
            event.processingStatus,
          ],
        );
        return { duplicate: false, eventId: String(result.insertId) };
      } catch (error) {
        if (error.code !== "ER_DUP_ENTRY") throw error;
        return { duplicate: true };
      }
    },
    async findAddMoneyTransactionForUser(userId, requestId) {
      const [rows] = await db.execute(
        `SELECT * FROM payment_transactions WHERE user_id = ? AND request_id = ? LIMIT 1`,
        [userId, requestId],
      );
      return mapSchemeManagedPayment(rows[0]);
    },
    async findIdempotentAddMoney({ userId, idempotencyKey }) {
      const [rows] = await db.execute(
        `SELECT * FROM payment_transactions WHERE user_id = ? AND idempotency_key = ? LIMIT 1`,
        [userId, idempotencyKey],
      );
      return mapSchemeManagedPayment(rows[0]);
    },
    async persistAddMoneyInitiation(data) {
      return transaction(async (connection) => {
        try {
          const [result] = await connection.execute(
            `INSERT INTO payment_transactions
            (request_id, idempotency_key, idempotency_payload_hash, user_id, scheme_id, scheme_version_id, gateway_code,
             requested_amount_paise, payable_amount_paise, wallet_credit_paise, cashback_paise, reward_points, currency,
             status, provider_request_id, provider_order_id, gateway_order_id, payment_link, charge_snapshot,
             calculation_snapshot, provider_response, reconciliation_required, initiated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              data.request_id,
              data.idempotency_key,
              data.idempotency_payload_hash,
              data.user_id,
              data.scheme_id,
              data.scheme_version_id,
              data.gateway_code,
              data.requested_amount_paise,
              data.payable_amount_paise,
              data.wallet_credit_paise,
              data.cashback_paise,
              data.reward_points,
              data.currency,
              data.status,
              data.provider_request_id,
              data.provider_order_id,
              data.gateway_order_id,
              data.payment_link,
              jsonParam(data.charge_snapshot),
              jsonParam(data.calculation_snapshot),
              jsonParam(data.provider_response),
              0,
              data.initiated_at,
            ],
          );
          const [rows] = await connection.execute(
            `SELECT * FROM payment_transactions WHERE id = ?`,
            [result.insertId],
          );
          return {
            created: true,
            transaction: mapSchemeManagedPayment(rows[0]),
          };
        } catch (error) {
          if (error.code !== "ER_DUP_ENTRY") throw error;
          const [rows] = await connection.execute(
            `SELECT * FROM payment_transactions WHERE user_id = ? AND idempotency_key = ? FOR UPDATE`,
            [data.user_id, data.idempotency_key],
          );
          if (!rows[0]) throw error;
          return {
            created: false,
            transaction: mapSchemeManagedPayment(rows[0]),
          };
        }
      });
    },
    async updateAddMoneyInitiation(requestId, patch) {
      const columns = {
        status: "status",
        provider_request_id: "provider_request_id",
        provider_order_id: "provider_order_id",
        gateway_order_id: "gateway_order_id",
        payment_link: "payment_link",
        provider_response: "provider_response",
        failure_reason: "failure_reason",
        reconciliation_required: "reconciliation_required",
        pending_at: "pending_at",
      };
      const entries = Object.entries(patch).filter(([key]) => columns[key]);
      if (!entries.length)
        throw unavailable(
          "No supported Add Money transaction fields were supplied",
        );
      const set = entries.map(([key]) => `\`${columns[key]}\` = ?`).join(", ");
      const values = entries.map(([key, value]) =>
        key === "provider_response"
          ? jsonParam(value)
          : key === "reconciliation_required"
            ? Number(Boolean(value))
            : value,
      );
      await db.execute(
        `UPDATE payment_transactions SET ${set} WHERE request_id = ?`,
        [...values, requestId],
      );
      const [rows] = await db.execute(
        `SELECT * FROM payment_transactions WHERE request_id = ? LIMIT 1`,
        [requestId],
      );
      return mapSchemeManagedPayment(rows[0]);
    },
    async processAddMoneyCallbackAtomically(input) {
      if (input?.authenticationVerified !== true)
        throw invalid(
          "Payment callback is not authenticated",
          "PAYMENT_CALLBACK_UNAUTHENTICATED",
        );
      if (
        typeof input.requestId !== "string" ||
        !/^[A-Za-z0-9._:-]{8,128}$/.test(input.requestId)
      )
        throw invalid(
          "Invalid payment callback request",
          "PAYMENT_CALLBACK_INVALID",
        );
      if (
        typeof input.fingerprint !== "string" ||
        !/^[a-f0-9]{64}$/i.test(input.fingerprint)
      )
        throw invalid(
          "Invalid payment callback fingerprint",
          "PAYMENT_CALLBACK_INVALID",
        );
      if (!["SUCCESS", "PENDING", "FAILED"].includes(input.status))
        throw invalid(
          "Invalid payment callback status",
          "PAYMENT_CALLBACK_INVALID",
        );
      return transaction(async (connection) => {
        const [rows] = await connection.execute(
          `SELECT id, user_id, request_id, gateway_code, provider_order_id, payable_amount_paise,
                  wallet_credit_paise, cashback_paise, reward_points, status
             FROM payment_transactions WHERE request_id = ? FOR UPDATE`,
          [input.requestId],
        );
        const payment = rows[0];
        if (
          !payment ||
          String(payment.gateway_code) !== String(input.gatewayCode) ||
          String(payment.provider_order_id || "") !== String(input.orderId) ||
          storedPaise(payment.payable_amount_paise, "payable amount") !==
            storedPaise(input.amountPaise, "callback amount")
        ) {
          throw conflict(
            "Callback does not match the stored payment",
            "PAYMENT_CALLBACK_MISMATCH",
          );
        }
        const [seen] = await connection.execute(
          `SELECT id FROM payment_callback_events WHERE gateway_code = ? AND event_fingerprint = ? LIMIT 1`,
          [payment.gateway_code, input.fingerprint],
        );
        if (seen.length)
          return {
            duplicate: true,
            status: String(payment.status),
            settled: String(payment.status) === "SUCCESS",
          };
        await connection.execute(
          `INSERT INTO payment_callback_events
             (payment_id, gateway_code, event_fingerprint, authentication_verified, processing_status,
              provider_request_id, provider_order_id, payload, processed_at)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
          [
            payment.id,
            payment.gateway_code,
            input.fingerprint,
            input.status === "SUCCESS" ? "PROCESSED" : "RECEIVED",
            input.requestId,
            input.orderId,
            jsonParam(input.payload),
          ],
        );
        const current = String(payment.status);
        if (current === "SUCCESS" && input.status !== "SUCCESS")
          return {
            duplicate: false,
            status: current,
            settled: true,
            credited: false,
          };
        if (["FAILED", "REVERSED"].includes(current))
          return {
            duplicate: false,
            status: current,
            settled: false,
            credited: false,
          };
        if (current === "SUCCESS")
          throw conflict(
            "Payment is already settled",
            "PAYMENT_ALREADY_SETTLED",
          );
        if (!["INITIATED", "PENDING"].includes(current))
          throw invalid(
            "Stored payment state is invalid for callback processing",
            "PAYMENT_STATE_INVALID",
          );
        if (input.status !== "SUCCESS") {
          await connection.execute(
            "UPDATE payment_transactions SET status = ? WHERE id = ?",
            [input.status, payment.id],
          );
          await connection.execute(
            `INSERT INTO payment_state_events (payment_id, previous_state, new_state, reason, metadata)
             VALUES (?, ?, ?, 'PROVIDER_CALLBACK', ?)`,
            [
              payment.id,
              current,
              input.status,
              jsonParam({ fingerprint: input.fingerprint }),
            ],
          );
          return {
            duplicate: false,
            status: input.status,
            settled: false,
            credited: false,
          };
        }
        return {
          duplicate: false,
          status: "SUCCESS",
          settled: true,
          credited: true,
          ...(await settleAddMoney(connection, payment, input)),
        };
      });
    },
    async findIdempotentInitiation(scope) {
      const [rows] = await db.execute(
        `${PAYMENT_SELECT} WHERE user_id = ? AND operation = ? AND idempotency_key = ? LIMIT 1`,
        [scope.userId, scope.operation, scope.idempotencyKey],
      );
      return mapPayment(rows[0]);
    },
    async persistInitiation(data) {
      return persistUniquePayment(data);
    },
    async findTransactionForUser(userId, requestId) {
      const [rows] = await db.execute(
        `${PAYMENT_SELECT} WHERE request_id = ? AND (user_id = ? OR initiator_user_id = ?) LIMIT 1`,
        [requestId, userId, userId],
      );
      return mapPayment(rows[0]);
    },
    async updateInitiation(requestId, patch) {
      return patchPayment(requestId, patch, "ADD_MONEY_DIAMOND_4");
    },
    async processCallbackAtomically(input) {
      const result = await transaction(async (connection) => {
        const [rows] = await connection.execute(
          `SELECT id, status, settlement_status, amount_paise, gateway_order_id FROM payment_transactions
            WHERE gateway = ? AND request_id = ? FOR UPDATE`,
          [input.gateway, input.requestId],
        );
        const current = rows[0];
        const mismatchCode =
          !current ||
          String(current.gateway_order_id || "") !== input.gatewayOrderId
            ? "PAYMENT_CALLBACK_MISMATCH"
            : String(current.amount_paise) !== String(input.amountPaise)
              ? "PAYMENT_AMOUNT_MISMATCH"
              : null;
        if (mismatchCode) {
          await connection.execute(
            `INSERT IGNORE INTO payment_webhook_events (payment_transaction_id, gateway, request_id, gateway_order_id, event_fingerprint, sanitized_payload, authentication_verified, processing_status, processed_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, CURRENT_TIMESTAMP)`,
            [
              current?.id || null,
              input.gateway,
              input.requestId,
              input.gatewayOrderId,
              input.event.fingerprint,
              jsonParam(input.event.payload),
              mismatchCode === "PAYMENT_AMOUNT_MISMATCH"
                ? "REJECTED_AMOUNT_MISMATCH"
                : "REJECTED_MISMATCH",
            ],
          );
          return { rejectedCode: mismatchCode };
        }
        const [duplicates] = await connection.execute(
          "SELECT id FROM payment_webhook_events WHERE gateway = ? AND event_fingerprint = ? LIMIT 1",
          [input.gateway, input.event.fingerprint],
        );
        if (duplicates.length)
          return {
            duplicate: true,
            status: current.status,
            settlement_status: current.settlement_status,
          };
        const nextStatus = input.transitionStatus(current.status);
        await connection.execute(
          `INSERT INTO payment_webhook_events (payment_transaction_id, gateway, request_id, gateway_order_id, event_fingerprint, sanitized_payload, authentication_verified, processing_status, processed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
          [
            current.id,
            input.gateway,
            input.requestId,
            input.gatewayOrderId,
            input.event.fingerprint,
            jsonParam(input.event.payload),
            Boolean(input.event.authenticationVerified),
            input.event.processingStatus,
          ],
        );
        await connection.execute(
          "UPDATE payment_transactions SET status = ? WHERE id = ?",
          [nextStatus, current.id],
        );
        return {
          duplicate: false,
          status: nextStatus,
          settlement_status: current.settlement_status,
        };
      });
      if (result.rejectedCode === "PAYMENT_AMOUNT_MISMATCH")
        throw new ApiError(
          409,
          "Payment callback amount does not match",
          [],
          result.rejectedCode,
        );
      if (result.rejectedCode)
        throw new ApiError(
          409,
          "Payment callback does not match a transaction",
          [],
          result.rejectedCode,
        );
      return result;
    },
    async recordRejectedCallback(event) {
      await db.execute(
        `INSERT IGNORE INTO payment_webhook_events (gateway, request_id, gateway_order_id, event_fingerprint, sanitized_payload, authentication_verified, processing_status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          event.gateway,
          event.payload?.requestId || null,
          event.payload?.orderId || null,
          event.fingerprint,
          jsonParam(event.payload),
          false,
          event.processingStatus,
        ],
      );
    },
    async findReconciliationCandidates({ olderThanMinutes, limit }) {
      const [rows] = await db.execute(
        `SELECT id, request_id, gateway, operation, status, initiation_status_code, settlement_status, created_at, updated_at
           FROM payment_transactions WHERE (reconciliation_required = 1 OR status IN ('PENDING', 'UNKNOWN'))
          AND updated_at <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
          ORDER BY updated_at LIMIT ?`,
        [olderThanMinutes, limit],
      );
      return rows;
    },
    async beginReconciliationAttempt({ requestId, capability }) {
      if (
        typeof capability !== "string" ||
        !/^[A-Za-z0-9_.:-]{1,80}$/.test(capability)
      )
        throw invalid("Invalid reconciliation capability");
      return transaction(async (connection) => {
        const [payments] = await connection.execute(
          "SELECT id, status, reconciliation_required FROM payment_transactions WHERE request_id = ? FOR UPDATE",
          [requestId],
        );
        if (
          !payments.length ||
          (!payments[0].reconciliation_required &&
            !["PENDING", "UNKNOWN"].includes(payments[0].status))
        )
          return null;
        const [attempts] = await connection.execute(
          "SELECT COALESCE(MAX(attempt_number), 0) AS lastAttempt FROM payment_reconciliation_attempts WHERE payment_transaction_id = ?",
          [payments[0].id],
        );
        const attemptNumber = Number(attempts[0].lastAttempt) + 1;
        const [created] = await connection.execute(
          "INSERT INTO payment_reconciliation_attempts (payment_transaction_id, attempt_number, status, capability) VALUES (?, ?, 'STARTED', ?)",
          [payments[0].id, attemptNumber, capability],
        );
        return {
          id: created.insertId,
          request_id: requestId,
          attempt_number: attemptNumber,
          status: "STARTED",
          capability,
        };
      });
    },
    async finishReconciliationAttempt({
      attemptId,
      status,
      evidenceFingerprint = null,
      sanitizedResult = null,
    }) {
      if (!["MATCHED", "UNRESOLVED", "FAILED"].includes(status))
        throw invalid("Invalid reconciliation outcome");
      if (
        evidenceFingerprint !== null &&
        !/^[a-f0-9]{64}$/i.test(evidenceFingerprint)
      )
        throw invalid("Invalid reconciliation evidence fingerprint");
      return transaction(async (connection) => {
        const [current] = await connection.execute(
          "SELECT id, payment_transaction_id, status FROM payment_reconciliation_attempts WHERE id = ? FOR UPDATE",
          [attemptId],
        );
        if (!current.length) return null;
        if (current[0].status !== "STARTED")
          return {
            id: current[0].id,
            status: current[0].status,
            duplicate: true,
          };
        await connection.execute(
          "UPDATE payment_reconciliation_attempts SET status = ?, evidence_fingerprint = ?, sanitized_result = ? WHERE id = ?",
          [
            status,
            evidenceFingerprint,
            jsonParam(safeReconciliationResult(sanitizedResult)),
            attemptId,
          ],
        );
        const [updated] = await connection.execute(
          "SELECT id, payment_transaction_id, status, capability, evidence_fingerprint, attempted_at FROM payment_reconciliation_attempts WHERE id = ?",
          [attemptId],
        );
        return updated[0];
      });
    },
    async updateSettlement(
      requestId,
      {
        status,
        amountPaise,
        evidenceType,
        evidenceReference,
        gateway = "PREMIUM_PG_3",
        providerSettlementReference = null,
      },
    ) {
      const allowed = [
        "SETTLEMENT_PENDING",
        "SETTLED",
        "SETTLEMENT_FAILED",
        "UNCONFIRMED",
      ];
      if (!allowed.includes(status))
        throw invalid("Invalid settlement status", "SETTLEMENT_STATUS_INVALID");
      return transaction(async (connection) => {
        const [rows] = await connection.execute(
          "SELECT id, status AS paymentStatus, settlement_status AS settlementStatus FROM payment_transactions WHERE request_id = ? AND gateway = ? FOR UPDATE",
          [requestId, gateway],
        );
        if (!rows.length) return null;
        if (status === "SETTLED" && rows[0].paymentStatus !== "SUCCESS")
          throw invalid(
            "Settlement cannot be confirmed before payment success",
            "PAYMENT_NOT_SUCCESSFUL",
          );
        const amount = amountPaise == null ? null : String(amountPaise);
        const fingerprint = digest(
          JSON.stringify({
            requestId,
            gateway,
            providerSettlementReference,
            status,
            amount,
            evidenceType: evidenceType || "INTERNAL",
            evidenceReference: evidenceReference || null,
          }),
        );
        const [duplicate] = await connection.execute(
          "SELECT id FROM payment_settlements WHERE gateway = ? AND settlement_fingerprint = ? LIMIT 1",
          [gateway, fingerprint],
        );
        if (duplicate.length)
          return {
            request_id: requestId,
            settlement_status: rows[0].settlementStatus,
            payment_status: rows[0].paymentStatus,
            duplicate: true,
          };
        const nextSettlementStatus = transitionSettlement(
          rows[0].settlementStatus,
          status,
        );
        await connection.execute(
          "UPDATE payment_transactions SET settlement_status = ?, settlement_amount_paise = ? WHERE id = ?",
          [nextSettlementStatus, amount, rows[0].id],
        );
        await connection.execute(
          `INSERT INTO payment_settlements (payment_transaction_id, gateway, provider_settlement_reference, settlement_fingerprint, status, amount_paise, evidence_type, evidence_reference)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            rows[0].id,
            gateway,
            providerSettlementReference,
            fingerprint,
            nextSettlementStatus === "SETTLED"
              ? "SETTLED"
              : nextSettlementStatus === "SETTLEMENT_FAILED"
                ? "FAILED"
                : nextSettlementStatus === "SETTLEMENT_PENDING"
                  ? "PENDING"
                  : "UNKNOWN",
            amount,
            evidenceType || "INTERNAL",
            evidenceReference || null,
          ],
        );
        return {
          request_id: requestId,
          settlement_status: nextSettlementStatus,
          payment_status: rows[0].paymentStatus,
        };
      });
    },
    async listBeneficiaries({ userId }) {
      const [rows] = await db.execute(
        `SELECT CAST(b.id AS CHAR) AS id, b.display_name, b.masked_account_reference, b.verification_status, b.status
        FROM payout_beneficiaries b JOIN users u ON u.id=b.user_id AND u.status='active' AND u.role_id=2
        WHERE b.user_id = CAST(? AS UNSIGNED) AND b.status='ACTIVE' AND b.recipient_id IS NULL ORDER BY b.id DESC`,
        [payoutId(userId)],
      );
      return rows.map(safeBeneficiary);
    },
    async findBeneficiaryForUser({ userId, beneficiaryId }) {
      const [[row]] = await db.execute(
        `SELECT CAST(id AS CHAR) AS id, display_name, masked_account_reference, verification_status, status
        FROM payout_beneficiaries WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED)`,
        [payoutId(beneficiaryId), payoutId(userId)],
      );
      return safeBeneficiary(row);
    },
    async recordBeneficiaryVerification({
      userId,
      beneficiaryId,
      normalizedResult,
    }) {
      const status = normalizedResult?.status;
      if (!["PENDING", "VERIFIED", "FAILED", "UNKNOWN"].includes(status))
        throw invalid(
          "Provider returned an invalid beneficiary verification status",
        );
      const [result] = await db.execute(
        `UPDATE payout_beneficiaries SET verification_status = ?
        WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED) AND recipient_id IS NULL AND gateway <> ?`,
        [
          status,
          payoutId(beneficiaryId),
          payoutId(userId),
          LOCAL_BANK_DESTINATION,
        ],
      );
      return result.affectedRows
        ? this.findBeneficiaryForUser({ userId, beneficiaryId })
        : null;
    },
    async verifyBeneficiary(args) {
      return this.recordBeneficiaryVerification(args);
    },
    async createBeneficiary({ userId, normalized }) {
      if (
        !normalized ||
        typeof normalized.providerReference !== "string" ||
        !normalized.providerReference ||
        normalized.providerReference.length > 255
      )
        throw invalid("Provider beneficiary reference is invalid");
      const gateway =
        typeof normalized.gateway === "string"
          ? normalized.gateway
          : "UNCONFIGURED";
      const verification = [
        "NOT_VERIFIED",
        "PENDING",
        "VERIFIED",
        "FAILED",
        "UNKNOWN",
      ].includes(normalized.verificationStatus)
        ? normalized.verificationStatus
        : "UNKNOWN";
      const safe = safeBeneficiary({
        display_name: normalized.displayName,
        masked_account_reference: normalized.maskedAccountReference,
      });
      return transaction(async (connection) => {
        await payoutWrite(
          connection,
          `INSERT INTO payout_beneficiaries (user_id, gateway, provider_beneficiary_reference,
          display_name, masked_account_reference, verification_status) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            payoutId(userId),
            gateway,
            normalized.providerReference,
            safe.display_name,
            safe.masked_account_reference,
            verification,
          ],
        );
        const [[{ id }]] = await connection.execute(
          "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
        );
        return {
          id,
          display_name: safe.display_name,
          masked_account_reference: safe.masked_account_reference,
          verification_status: verification,
          status: "ACTIVE",
        };
      });
    },
    async findIdempotentPayout(scope) {
      if (scope.operation !== "PAYOUT") return null;
      const [rows] = await db.execute(
        `${PAYOUT_SELECT} WHERE user_id = CAST(? AS UNSIGNED) AND idempotency_key = ?`,
        [payoutId(scope.userId), validateIdempotencyKey(scope.idempotencyKey)],
      );
      return rows[0] || null;
    },
    async findPayoutBeneficiary({ userId, beneficiaryId }) {
      return this.findBeneficiaryForUser({ userId, beneficiaryId });
    },
    async grantPayoutEligibility(input) {
      const proof = await verifyEligibilityProof(
        verifyPayoutClearingEvidence,
        input,
      );
      return transaction(async (connection) => {
        const balance = await lockMainWallet(connection, input.userId);
        const eligibility = await readPayoutEligibility(
          connection,
          input.userId,
          balance,
        );
        return grantPayoutEligibility(connection, eligibility, input, proof);
      });
    },
    async revokePayoutEligibility(input) {
      return transaction(async (connection) => {
        const balance = await lockMainWallet(connection, input.userId);
        const eligibility = await readPayoutEligibility(
          connection,
          input.userId,
          balance,
        );
        return revokePayoutEligibility(connection, eligibility, input);
      });
    },
    async issuePayoutQuote({
      userId,
      beneficiaryId,
      principalPaise,
      fundingMode = "WALLET",
    }) {
      payoutId(userId);
      payoutId(beneficiaryId);
      if (payoutPaise(principalPaise) === 0n)
        throw invalid("Payout principal must be positive");
      return transaction(async (connection) => {
        const terms = await currentPayoutTerms(
          connection,
          { userId, beneficiaryId, principalPaise },
          payoutPolicy,
        );
        if (
          payoutPolicy?.serviceCode === "DMT" &&
          fundingMode !== "WALLET"
        ) {
          throw invalid("Invalid DMT funding mode");
        }
        const snapshot =
          payoutPolicy?.serviceCode === "DMT"
            ? { ...terms, fundingMode }
            : terms;
        const id = randomUUID();
        const fingerprint = payoutQuoteFingerprint(id, snapshot);
        await payoutWrite(
          connection,
          `INSERT INTO payout_quotes (id, user_id, beneficiary_id, scheme_id, scheme_version_id,
          snapshot, fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)))`,
          [
            id,
            userId,
            beneficiaryId,
            terms.schemeId,
            terms.schemeVersionId,
            JSON.stringify(snapshot),
            fingerprint,
            payoutPolicy.quoteTtlSeconds,
          ],
        );
        const [[{ expiresAt }]] = await connection.execute(
          `SELECT DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt
          FROM payout_quotes WHERE id = ?`,
          [id],
        );
        const { currency, feePaise, taxPaise, discountPaise, totalDebitPaise } =
          terms;
        return {
          id,
          fingerprint,
          expiresAt,
          beneficiaryId,
          currency,
          principalPaise: terms.principalPaise,
          ...(terms.enteredAmountPaise
            ? { enteredAmountPaise: terms.enteredAmountPaise }
            : {}),
          feePaise,
          taxPaise,
          discountPaise,
          totalDebitPaise,
          ...(terms.recipientId
            ? {
                fundingMode,
                verificationEvidenceId: terms.verificationEvidenceId,
                recipientId: terms.recipientId,
                transferMode: terms.transferMode,
              }
            : {}),
        };
      });
    },
    async payoutQuoteFundingMode({ userId, quoteId }) {
      payoutId(userId);
      if (typeof quoteId !== "string" || !/^[a-f0-9-]{36}$/.test(quoteId))
        throw invalid("Invalid payout quote ID");
      const [[row]] = await db.execute(
        `SELECT JSON_UNQUOTE(JSON_EXTRACT(snapshot, '$.fundingMode')) AS fundingMode
        FROM payout_quotes WHERE id=? AND user_id=CAST(? AS UNSIGNED)`,
        [quoteId, userId],
      );
      return row ? row.fundingMode || "WALLET" : null;
    },
    async confirmDmtPayout({ userId, previewId, fingerprint, idempotencyKey, dispatchDetails }) {
      if (payoutPolicy?.serviceCode !== "DMT") throw invalid("DMT payout policy required");
      return this.confirmPayoutQuote({
        userId, quoteId: previewId, fingerprint, idempotencyKey, dispatchDetails, fromPreview: true,
      });
    },
    async confirmPayoutQuote({
      userId,
      quoteId,
      fingerprint,
      idempotencyKey,
      dispatchDetails,
      fromPreview = false,
    }) {
      payoutId(userId);
      quoteCredentials(quoteId, fingerprint);
      validateIdempotencyKey(idempotencyKey);
      const payloadHash = hashIdempotencyPayload({
        operation: "PAYOUT",
        ...(fromPreview ? { previewId: quoteId } : { quoteId }),
        fingerprint,
      });
      return transaction(async (connection) => {
        // The wallet lock serializes replays, balance checks and velocity limits with all payout writes.
        const before = await lockMainWallet(connection, userId);
        const [[existing]] = await connection.execute(
          `${PAYOUT_SELECT} WHERE user_id = CAST(? AS UNSIGNED) AND idempotency_key = ?`,
          [userId, idempotencyKey],
        );
        if (existing) {
          assertIdempotencyPayloadMatches(existing, payloadHash);
          return { created: false, transaction: existing };
        }
        if (payoutPolicy?.serviceCode === "DMT") {
          const [[developmentKey]] = await connection.execute(
            `SELECT 1 FROM dmt_dev_unfunded_payouts
            WHERE user_id=CAST(? AS UNSIGNED) AND idempotency_key=?`,
            [userId, idempotencyKey],
          );
          if (developmentKey)
            throw conflict(
              "Payout request key belongs to another transfer",
              "IDEMPOTENCY_KEY_REUSED",
            );
        }
        const [[quote]] = await connection.execute(
          `SELECT CAST(beneficiary_id AS CHAR) AS beneficiaryId,
          CAST(scheme_id AS CHAR) AS schemeId, CAST(scheme_version_id AS CHAR) AS schemeVersionId,
          snapshot, fingerprint, confirmed_preview_id AS confirmedPreviewId, expires_at <= UTC_TIMESTAMP(3) AS expired FROM payout_quotes
          WHERE id = ? AND user_id = CAST(? AS UNSIGNED) FOR SHARE`,
          [quoteId, userId],
        );
        if (!quote)
          throw new ApiError(404, fromPreview ? "Payout preview not found" : "Payout quote not found", [], "NOT_FOUND");
        if (Number(quote.expired))
          throw conflict(fromPreview ? "Payout preview has expired" : "Payout quote has expired",
            fromPreview ? "DMT_PREVIEW_EXPIRED" : "PAYOUT_QUOTE_EXPIRED");
        let snapshot = parseJson(quote.snapshot);
        let terms;
        if (fromPreview) {
          const previewId = quoteId;
          if (payoutPolicy?.serviceCode !== "DMT" ||
            snapshot?.kind !== DMT_PREPARATION ||
            snapshot.confirmationVersion !== 2 ||
            snapshot.mode !== payoutPolicy.mode ||
            snapshot.userId !== userId ||
            snapshot.beneficiaryId !== quote.beneficiaryId ||
            snapshot.schemeId !== quote.schemeId ||
            snapshot.schemeVersionId !== quote.schemeVersionId ||
            quote.fingerprint !== fingerprint ||
            hashIdempotencyPayload({ id: previewId, snapshot }) !== fingerprint) {
            throw conflict("Payout preparation changed", "DMT_PREVIEW_CHANGED");
          }
          const [[alreadyConfirmed]] = await connection.execute(
            "SELECT 1 FROM payout_quotes WHERE confirmed_preview_id=? FOR SHARE", [previewId],
          );
          if (alreadyConfirmed) throw conflict("Payout preview already used", "PAYOUT_QUOTE_USED");
          // Recheck the exact displayed preparation on the SAME connection and locks.
          const entered = payoutPaise(snapshot.enteredAmountPaise);
          const preview = await createDmtCustomerRepository({
            transaction: work => work(connection),
          }).previewDmtPayout({
            userId, recipientId: snapshot.recipientId, beneficiaryId: quote.beneficiaryId,
            amount: paiseToDecimal(entered), mode: snapshot.mode,
          }, { id: previewId, fingerprint });
          terms = await currentPayoutTerms(connection, {
            userId, beneficiaryId: quote.beneficiaryId, principalPaise: preview.enteredAmountPaise,
          }, payoutPolicy);
          if (terms.recipientId !== snapshot.recipientId ||
            terms.transferMode !== snapshot.mode ||
            terms.schemeId !== snapshot.schemeId ||
            terms.schemeVersionId !== snapshot.schemeVersionId ||
            terms.operatorId !== snapshot.operatorId ||
            terms.verificationEvidenceId !== preview.verificationEvidenceId ||
            terms.principalPaise !== preview.transferAmountPaise ||
            terms.enteredAmountPaise !== preview.enteredAmountPaise ||
            terms.totalDebitPaise !== preview.enteredAmountPaise ||
            BigInt(terms.feePaise) !== BigInt(preview.slabChargePaise) + BigInt(preview.instantChargePaise) ||
            terms.taxPaise !== "0" || terms.discountPaise !== "0") {
            throw conflict("Payout preparation changed", "DMT_PREVIEW_CHANGED");
          }
          // Final financial snapshot is an internal audit record, not a second API operation.
          snapshot = { ...terms, fundingMode: "WALLET" };
          quoteId = randomUUID();
          const [created] = await connection.execute(
            `INSERT INTO payout_quotes
            (id,user_id,beneficiary_id,scheme_id,scheme_version_id,snapshot,fingerprint,created_at,expires_at,confirmed_preview_id)
            SELECT ?,user_id,beneficiary_id,scheme_id,scheme_version_id,?,?,UTC_TIMESTAMP(3),expires_at,id
            FROM payout_quotes WHERE id=? AND expires_at>UTC_TIMESTAMP(3)`,
            [quoteId, JSON.stringify(snapshot), payoutQuoteFingerprint(quoteId, snapshot), previewId],
          );
          if (created.affectedRows !== 1)
            throw conflict("Payout preparation expired", "DMT_PREVIEW_EXPIRED");
        }
        if (!fromPreview && (snapshot?.kind === DMT_PREPARATION || quote.confirmedPreviewId))
          throw conflict(
            "Payout preparation cannot be executed",
            "PAYOUT_POLICY_BLOCKED",
          );
        if (
          !snapshot ||
          (payoutPolicy?.serviceCode === "DMT" &&
            snapshot.fundingMode !== "WALLET") ||
          (!fromPreview && (fingerprint !== quote.fingerprint ||
            payoutQuoteFingerprint(quoteId, snapshot) !== fingerprint)) ||
          snapshot.schemeId !== quote.schemeId ||
          snapshot.schemeVersionId !== quote.schemeVersionId
        ) {
          throw conflict("Payout quote changed", "PAYOUT_QUOTE_CHANGED");
        }
        const [[used]] = await connection.execute(
          "SELECT 1 FROM payouts WHERE quote_id = ?",
          [quoteId],
        );
        if (used)
          throw conflict("Payout quote already used", "PAYOUT_QUOTE_USED");
        const [[developmentUsed]] = await connection.execute(
          "SELECT 1 FROM dmt_dev_unfunded_payouts WHERE quote_id = ?",
          [quoteId],
        );
        if (developmentUsed)
          throw conflict(
            "Payout quote already used by a development transaction",
            "PAYOUT_QUOTE_USED",
          );
        if (payoutPolicy?.serviceCode === "DMT") {
          try {
            await connection.execute(
              `INSERT INTO dmt_payout_request_claims (user_id,idempotency_key,quote_id,funding_mode)
              VALUES (?,?,?,'WALLET')`,
              [userId, idempotencyKey, quoteId],
            );
          } catch (error) {
            if (error?.code === "ER_DUP_ENTRY")
              throw conflict(
                "Payout request key belongs to another transfer",
                "IDEMPOTENCY_KEY_REUSED",
              );
            throw error;
          }
        }
        if (
          payoutPolicy.serviceCode === "DMT" &&
          !snapshot.enteredAmountPaise
        ) {
          throw conflict("Payout quote changed", "PAYOUT_QUOTE_CHANGED");
        }
        terms ??= await currentPayoutTerms(
          connection,
          {
            userId,
            beneficiaryId: quote.beneficiaryId,
            principalPaise:
              snapshot.enteredAmountPaise ?? snapshot.principalPaise,
          },
          payoutPolicy,
        );
        const { fundingMode: _fundingMode, ...pricedSnapshot } = snapshot;
        if (
          hashIdempotencyPayload(terms) !==
          hashIdempotencyPayload(pricedSnapshot)
        )
          throw conflict("Payout quote changed", "PAYOUT_QUOTE_CHANGED");
        let validatedDispatch = null;
        if (terms.recipientId && terms.transferMode) {
          const [[recipient]] = await connection.execute(
            `SELECT number_fingerprint FROM dmt_saved_recipient_numbers
            WHERE id=CAST(? AS UNSIGNED) AND payer_id=CAST(? AS UNSIGNED) FOR SHARE`,
            [terms.recipientId, userId],
          );
          if (!recipient || !dispatchDetails || !terms.transferMode)
            throw invalid("DMT dispatch details are required");
          try {
            const details = validateDmtDispatchDetails({
              payerId: userId,
              numberFingerprint: recipient.number_fingerprint,
              ...dispatchDetails,
            });
            validatedDispatch = details;
          } catch {
            throw invalid(
              "DMT recipient contact or location does not match the saved recipient",
            );
          }
        }
        const amount = payoutPaise(terms.totalDebitPaise);
        await checkPayoutVelocity(
          connection,
          userId,
          payoutPaise(terms.enteredAmountPaise ?? terms.principalPaise),
          payoutPolicy,
        );
        if (before < amount)
          throw conflict(
            "Insufficient main wallet balance",
            "PAYOUT_INSUFFICIENT_FUNDS",
          );
        const eligibility = await readPayoutEligibility(
          connection,
          userId,
          before,
        );
        requirePayoutEligibility(eligibility);
        if (eligibility.available < amount)
          throw conflict(
            "Insufficient proven withdrawable funds",
            "PAYOUT_ELIGIBILITY_INSUFFICIENT",
          );
        const requestId = randomUUID();
        const [[beneficiary]] = await connection.execute(
          `SELECT gateway, masked_account_reference, verification_status FROM payout_beneficiaries
          WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED) FOR SHARE`,
          [quote.beneficiaryId, userId],
        );
        const [[availableQuote]] = await connection.execute(
          "SELECT 1 FROM payout_quotes WHERE id = ? AND expires_at > UTC_TIMESTAMP(3) FOR SHARE",
          [quoteId],
        );
        if (!availableQuote)
          throw conflict("Payout quote has expired", "PAYOUT_QUOTE_EXPIRED");
        await payoutWrite(
          connection,
          `INSERT INTO payouts (request_id, user_id, beneficiary_id, idempotency_key,
          idempotency_payload_hash, amount_paise, currency, quote_id, total_debit_paise, beneficiary_gateway, beneficiary_masked_reference, beneficiary_verification_status)
          VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?)`,
          [
            requestId,
            userId,
            quote.beneficiaryId,
            idempotencyKey,
            payloadHash,
            terms.principalPaise,
            quoteId,
            terms.totalDebitPaise,
            beneficiary.gateway,
            safeBeneficiary(beneficiary).masked_account_reference,
            beneficiary.verification_status,
          ],
        );
        const [[payout]] = await connection.execute(
          `${PAYOUT_SELECT} WHERE request_id = ?`,
          [requestId],
        );
        const payload = validatedDispatch && encryptDmtDispatchDetails(payout.id, validatedDispatch);
        if (payload)
          await payoutWrite(
            connection,
            `INSERT INTO dmt_payout_dispatch_details
          (payout_id,user_id,encrypted_payload) VALUES (?,?,?)`,
            [payout.id, userId, payload],
          );
        const debitId = await writePayoutWallet(
          connection,
          payout,
          before,
          before - amount,
          amount,
        );
        await recordPayoutEligibility(connection, {
          userId,
          kind: "PAYOUT_HOLD",
          entryId: debitId,
          delta: -amount,
        });
        await payoutWrite(
          connection,
          `INSERT INTO payout_reservations (payout_id, user_id, amount_paise, debit_entry_id)
          VALUES (?, ?, ?, ?)`,
          [payout.id, userId, amount.toString(), debitId],
        );
        await payoutWrite(
          connection,
          `INSERT INTO payout_dispatch_outbox (payout_id, submission_key) VALUES (?, ?)`,
          [
            payout.id,
            payload
              ? fundedSubmissionKey(payout, snapshot, debitId, payload)
              : digest(`${payout.request_id}:payout-submission`),
          ],
        );
        await payoutEvent(
          connection,
          payout.id,
          null,
          "PENDING",
          "FUNDS_RESERVED",
        );
        return { created: true, fundsSecured: true, transaction: payout };
      });
    },
    async withDmtSubmissionLock(requestId, work) {
      return withPayoutSubmissionLock(db, requestId, async connection => {
        // Reuse the lock-owning connection for each short transaction. Never
        // hold a DB transaction open across the provider HTTP request.
        const scopedConnection = new Proxy(connection, {
          get(target, property) {
            if (property === "release") return () => {};
            const value = Reflect.get(target, property);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        const scoped = createMysqlPaymentRepository({
          execute: (...args) => connection.execute(...args),
          getConnection: async () => scopedConnection,
        }, { payoutPolicy, verifyPayoutClearingEvidence, accountVerificationQuoteTtlSeconds, accountVerificationExecution });
        return work(scoped);
      }, 0);
    },
    async claimPayoutDispatch(requestId) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        await requireFinancialKyc(connection, payout.user_id);
        if (
          payout.status !== "PENDING" ||
          dispatch.submission_started_at ||
          !(
            dispatch.state === "READY" ||
            (dispatch.state === "LEASED" && dispatch.expired)
          )
        )
          return null;
        await requireProductionDispatch(connection, payout, dispatch, payoutPolicy);
        const leaseToken = randomUUID();
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state = 'LEASED', lease_token = ?,
          lease_until = UTC_TIMESTAMP(3) + INTERVAL 30 SECOND WHERE payout_id = CAST(? AS UNSIGNED) AND submission_started_at IS NULL
          AND (state = 'READY' OR (state = 'LEASED' AND lease_until <= UTC_TIMESTAMP(3)))`,
          [leaseToken, payout.id],
        );
        await payoutEvent(
          connection,
          payout.id,
          payout.status,
          payout.status,
          "DISPATCH_LEASED",
        );
        return { leaseToken };
      });
    },
    async beginPayoutSubmission(requestId, leaseToken) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        await requireFinancialKyc(connection, payout.user_id);
        if (
          payout.status !== "PENDING" ||
          dispatch.state !== "LEASED" ||
          dispatch.expired ||
          !leaseToken ||
          dispatch.lease_token !== leaseToken
        )
          return null;
        await requireProductionDispatch(connection, payout, dispatch, payoutPolicy);
        const balance = await lockMainWallet(connection, payout.user_id);
        const eligibility = await readPayoutEligibility(
          connection,
          payout.user_id,
          balance,
        );
        requirePayoutEligibility(eligibility);
        const [[reservation]] = await connection.execute(
          `SELECT CAST(debit_entry_id AS CHAR) AS debit_entry_id
          FROM payout_reservations WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'HELD' FOR SHARE`,
          [payout.id],
        );
        if (
          !reservation ||
          eligibility.heldByDebit.get(reservation.debit_entry_id) !==
            BigInt(payout.total_debit_paise ?? payout.amount_paise)
        ) {
          throw conflict(
            "Reservation has no proven eligibility debit",
            "PAYOUT_ELIGIBILITY_INCOMPLETE",
          );
        }
        if (Number(dispatch.isDmt)) {
          const [[quote]] = await connection.execute(
            `SELECT snapshot FROM payout_quotes WHERE id=?`,
            [payout.quote_id],
          );
          const snapshot = parseJson(quote?.snapshot);
          const [[bank]] = await connection.execute(
            `SELECT b.*, CAST(b.recipient_id AS CHAR) AS recipientId
            FROM payout_beneficiaries b WHERE b.id=CAST(? AS UNSIGNED) AND b.user_id=CAST(? AS UNSIGNED) FOR SHARE`,
            [payout.beneficiary_id, payout.user_id],
          );
          const evidenceId =
            bank &&
            (await currentRecipientEvidence(connection, payout.user_id, bank, {
              lock: true,
            }));
          if (
            !evidenceId ||
            evidenceId !== snapshot?.verificationEvidenceId ||
            bank.status !== "ACTIVE" ||
            bank.recipientId !== snapshot.recipientId ||
            bank.verification_status !== "VERIFIED"
          ) {
            throw conflict(
              "DMT bank verification changed before submission",
              "DMT_BANK_UNVERIFIED",
            );
          }
        }
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state = 'SUBMITTING', submission_started_at = UTC_TIMESTAMP(3),
          lease_until = UTC_TIMESTAMP(3) + INTERVAL 60 SECOND
          WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'LEASED' AND lease_token = ? AND lease_until > UTC_TIMESTAMP(3)
          AND submission_started_at IS NULL`,
          [payout.id, leaseToken],
        );
        await payoutEvent(
          connection,
          payout.id,
          payout.status,
          payout.status,
          "SUBMISSION_MAY_HAVE_STARTED",
        );
        // Return the submission key only after the transaction commits the marker.
        return { submissionKey: dispatch.submission_key };
      });
    },
    async markPayoutSubmissionUnknown(requestId, leaseToken = null) {
      const mark = async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (payout.status === "UNKNOWN" && dispatch.state === "UNCERTAIN")
          return payout;
        if (
          payout.status !== "PENDING" ||
          dispatch.state !== "SUBMITTING" ||
          !(leaseToken === null
            ? dispatch.expired
            : dispatch.lease_token === leaseToken)
        )
          return null;
        if (leaseToken === null)
          await requireProductionDispatch(connection, payout, dispatch);
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state = 'UNCERTAIN', lease_token = NULL, lease_until = NULL
          WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'SUBMITTING'`,
          [payout.id],
        );
        return savePayoutStatus(
          connection,
          payout,
          "UNKNOWN",
          "SUBMISSION_UNCERTAIN",
        );
      };
      return leaseToken === null
        ? withPayoutSubmissionLock(db, requestId, connection => transaction(mark, connection), 0)
        : transaction(mark);
    },
    async markDmtPayoutPending(
      requestId,
      leaseToken,
      providerReference = null,
    ) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (dispatch.state === "UNCERTAIN" && payout.status === "PENDING")
          return payout;
        if (
          payout.status !== "PENDING" ||
          dispatch.state !== "SUBMITTING" ||
          dispatch.lease_token !== leaseToken
        )
          return null;
        if (providerReference !== null) {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(providerReference))
            throw invalid("Invalid provider payout reference");
          await payoutWrite(
            connection,
            `UPDATE payouts SET provider_reference=? WHERE id=CAST(? AS UNSIGNED)`,
            [providerReference, payout.id],
          );
        }
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state='UNCERTAIN', lease_token=NULL, lease_until=NULL
          WHERE payout_id=CAST(? AS UNSIGNED) AND state='SUBMITTING'`,
          [payout.id],
        );
        await payoutEvent(
          connection,
          payout.id,
          "PENDING",
          "PENDING",
          "PROVIDER_ACCEPTED_PENDING",
        );
        return payout;
      });
    },
    async getDmtPayoutCommand(requestId) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (
          payout.status !== "PENDING" ||
          !["LEASED", "SUBMITTING"].includes(dispatch.state)
        )
          return null;
        const [[details]] = await connection.execute(
          `SELECT encrypted_payload FROM dmt_payout_dispatch_details
          WHERE payout_id=CAST(? AS UNSIGNED) AND user_id=CAST(? AS UNSIGNED)`,
          [payout.id, payout.user_id],
        );
        const [[quote]] = await connection.execute(
          `SELECT snapshot FROM payout_quotes WHERE id=? AND user_id=?`,
          [payout.quote_id, payout.user_id],
        );
        const snapshot = parseJson(quote?.snapshot);
        if (!details || !snapshot?.recipientId || !snapshot.transferMode)
          throw unavailable("DMT dispatch details are unavailable");
        const [[bank]] = await connection.execute(
          `SELECT b.*, CAST(b.recipient_id AS CHAR) AS recipientId
          FROM payout_beneficiaries b WHERE b.id=CAST(? AS UNSIGNED) AND b.user_id=CAST(? AS UNSIGNED) FOR SHARE`,
          [payout.beneficiary_id, payout.user_id],
        );
        if (
          !bank ||
          bank.recipientId !== snapshot.recipientId ||
          bank.gateway !== "PAYTEAM_LOCAL_BANK" ||
          bank.verification_status !== "VERIFIED"
        )
          throw unavailable("Verified DMT destination changed");
        const evidenceId = await currentRecipientEvidence(
          connection,
          payout.user_id,
          bank,
          { lock: true },
        );
        if (evidenceId !== snapshot.verificationEvidenceId)
          throw unavailable("DMT verification evidence changed");
        const [[accepted]] = await connection.execute(
          `SELECT account_holder_name FROM dmt_verification_acceptances
          WHERE evidence_id=CAST(? AS UNSIGNED) AND declined_at IS NULL FOR SHARE`,
          [evidenceId],
        );
        if (
          !accepted?.account_holder_name ||
          !bank.bank_catalogue_name ||
          !bank.bank_ifsc_code
        ) {
          throw unavailable("Verified DMT bank details are unavailable");
        }
        const contact = decryptDmtDispatchDetails(
          payout.id,
          details.encrypted_payload,
        );
        return {
          requestId: payout.request_id,
          amount: paiseToDecimal(BigInt(payout.amount_paise)),
          ...contact,
          accountNumber: decryptAccountNumber(bank.bank_account_ciphertext),
          ifscCode: bank.bank_ifsc_code,
          beneficiaryName: accepted.account_holder_name,
          bankName: bank.bank_catalogue_name,
          transferMode: snapshot.transferMode,
        };
      });
    },
    async listExpiredPayoutSubmissions() {
      const [rows] =
        await db.execute(`SELECT p.request_id FROM payout_dispatch_outbox d JOIN payouts p ON p.id = d.payout_id
        WHERE d.state = 'SUBMITTING' AND d.lease_until <= UTC_TIMESTAMP(3) ORDER BY d.lease_until, d.payout_id LIMIT 100`);
      return rows;
    },
    async listRecoverableDmtPayouts(afterId = "0") {
      const [rows] = await db.execute(`SELECT CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
        JSON_UNQUOTE(JSON_EXTRACT(q.snapshot,'$.transferMode')) AS mode, d.state
        FROM dmt_payout_dispatch_details x JOIN payouts p ON p.id=x.payout_id
        JOIN payout_quotes q ON q.id=p.quote_id JOIN payout_dispatch_outbox d ON d.payout_id=p.id
        WHERE (d.state='READY' OR (d.state='LEASED' AND d.lease_until<=UTC_TIMESTAMP(3))
          OR (d.state='SUBMITTING' AND d.lease_until<=UTC_TIMESTAMP(3)))
          AND p.status='PENDING' AND p.id > CAST(? AS UNSIGNED)
          ORDER BY p.id LIMIT 50`, [afterId]);
      return rows;
    },
    async cancelUndispatchedPayout(requestId, leaseToken = null) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (payout.status === "CANCELLED") return payout;
        if (leaseToken && (dispatch.state !== "LEASED" || dispatch.lease_token !== leaseToken))
          return null;
        if (
          payout.status !== "PENDING" ||
          dispatch.submission_started_at ||
          !["READY", "LEASED"].includes(dispatch.state)
        ) {
          throw conflict(
            "Payout may have been submitted",
            "PAYOUT_DISPATCH_UNCERTAIN",
          );
        }
        await requireProductionDispatch(connection, payout, dispatch, payoutPolicy);
        return finalizePayout(
          connection,
          payout,
          dispatch,
          "CANCELLED",
          "UNDISPATCHED_CANCELLED",
        );
      });
    },
    // Internal accounting boundary for a validated immediate provider response.
    // An unsigned later callback must never call this method directly.
    async applyVerifiedPayoutOutcome(
      requestId,
      { status, evidenceReference, providerReference = null, utr = null },
    ) {
      if (
        !["SUCCESS", "FAILED"].includes(status) ||
        typeof evidenceReference !== "string" ||
        !/^[A-Za-z0-9._:-]{1,128}$/.test(evidenceReference) ||
        (providerReference !== null &&
          (typeof providerReference !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(providerReference))) ||
        (utr !== null && (typeof utr !== "string" || !/^[A-Za-z0-9_-]{4,64}$/.test(utr)))
      )
        throw invalid("A verified payout outcome reference is required");
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if ((payout.provider_reference && providerReference && payout.provider_reference !== providerReference) ||
            (payout.provider_utr && utr && payout.provider_utr !== utr))
          throw conflict("Payout provider evidence conflicts with stored state", "PAYOUT_OUTCOME_CONFLICT");
        if (
          payout.status === status &&
          dispatch.state === "CLOSED" &&
          dispatch.final_evidence_reference === evidenceReference
        )
          return payout;
        if (
          !["PENDING", "UNKNOWN"].includes(payout.status) ||
          !["SUBMITTING", "UNCERTAIN"].includes(dispatch.state)
        ) {
          throw conflict(
            "Payout outcome conflicts with stored state",
            "PAYOUT_OUTCOME_CONFLICT",
          );
        }
        if (Number(dispatch.isDmt)) {
          if (!providerReference || (status === "SUCCESS" && !utr) || (status === "FAILED" && utr))
            throw invalid("Incomplete DMT outcome evidence");
          await requireProductionDispatch(connection, payout, dispatch);
        }
        if (providerReference || utr)
          await payoutWrite(
            connection,
            `UPDATE payouts SET
          provider_reference=COALESCE(?,provider_reference),provider_utr=COALESCE(?,provider_utr)
          WHERE id=CAST(? AS UNSIGNED)`,
            [providerReference, utr, payout.id],
          );
        return finalizePayout(
          connection,
          payout,
          dispatch,
          status,
          "VERIFIED_OUTCOME",
          evidenceReference,
        );
      });
    },
    async reconcileDmtPayout({
      adminId,
      requestId,
      amount,
      status,
      evidenceReference,
      utr,
    }) {
      payoutId(adminId);
      if (
        typeof requestId !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(requestId) ||
        typeof amount !== "string" ||
        !/^[1-9]\d{0,11}\.\d{2}$/.test(amount) ||
        !["SUCCESS", "FAILED"].includes(status) ||
        typeof evidenceReference !== "string" ||
        !/^[A-Za-z0-9._:/-]{8,128}$/.test(evidenceReference) ||
        (utr != null &&
          (typeof utr !== "string" || !/^[A-Za-z0-9_-]{4,64}$/.test(utr))) ||
        (status === "SUCCESS" ? !utr : utr != null)
      ) {
        throw invalid(
          "A confirmed dashboard outcome, transfer amount, reference and successful UTR are required",
        );
      }
      return withPayoutSubmissionLock(db, requestId, connection => transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        const [[dmt]] = await connection.execute(
          `SELECT 1 FROM dmt_payout_dispatch_details
          WHERE payout_id=CAST(? AS UNSIGNED) AND user_id=CAST(? AS UNSIGNED)`,
          [payout.id, payout.user_id],
        );
        if (
          !dmt ||
          paiseToDecimal(
            storedPaise(payout.amount_paise, "transfer amount"),
          ) !== amount
        ) {
          throw conflict(
            "DMT payout reference or transfer amount does not match",
            "PAYOUT_OUTCOME_CONFLICT",
          );
        }
        const [[previous]] = await connection.execute(
          `SELECT status,evidence_reference AS evidenceReference,utr
          FROM dmt_payout_admin_reconciliations WHERE payout_id=CAST(? AS UNSIGNED)`,
          [payout.id],
        );
        if (
          payout.status === status &&
          dispatch.state === "CLOSED" &&
          previous?.status === status &&
          previous.evidenceReference === evidenceReference &&
          (previous.utr || null) === (utr || null)
        )
          return payout;
        if (
          !["PENDING", "UNKNOWN"].includes(payout.status) ||
          dispatch.state !== "UNCERTAIN"
        ) {
          throw conflict(
            "Payout outcome conflicts with stored state",
            "PAYOUT_OUTCOME_CONFLICT",
          );
        }
        await requireProductionDispatch(connection, payout, dispatch);
        await payoutWrite(
          connection,
          `INSERT INTO dmt_payout_admin_reconciliations
          (payout_id,admin_user_id,status,evidence_reference,utr) VALUES (?,?,?,?,?)`,
          [payout.id, adminId, status, evidenceReference, utr || null],
        );
        if (utr)
          await payoutWrite(
            connection,
            `UPDATE payouts SET provider_utr=? WHERE id=CAST(? AS UNSIGNED)`,
            [utr, payout.id],
          );
        return finalizePayout(
          connection,
          payout,
          dispatch,
          status,
          "ADMIN_RECONCILIATION",
          evidenceReference,
        );
      }, connection), 1);
    },
    async findPayoutForUser({ userId, payoutId: id }) {
      const [rows] = await db.execute(
        `${PAYOUT_SELECT} WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED)`,
        [payoutId(id), payoutId(userId)],
      );
      return rows[0] || null;
    },
    async findIdempotentBillEnquiry(scope) {
      const [rows] = await db.execute(
        "SELECT * FROM credit_card_bill_enquiries WHERE user_id = ? AND idempotency_key = ? LIMIT 1",
        [scope.userId, scope.idempotencyKey],
      );
      return mapEnquiry(rows[0]);
    },
    async persistBillEnquiry(enquiry) {
      return transaction(async (connection) => {
        try {
          const [result] = await connection.execute(
            "INSERT INTO credit_card_bill_enquiries (user_id, request_id, idempotency_key, idempotency_payload_hash, customer_reference_hash, status) VALUES (?, ?, ?, ?, ?, ?)",
            [
              enquiry.user_id,
              enquiry.request_id,
              enquiry.idempotency_key,
              enquiry.idempotency_payload_hash,
              enquiry.customer_reference_hash,
              enquiry.status,
            ],
          );
          const [rows] = await connection.execute(
            "SELECT * FROM credit_card_bill_enquiries WHERE id = ?",
            [result.insertId],
          );
          return { created: true, enquiry: mapEnquiry(rows[0]) };
        } catch (error) {
          if (error.code !== "ER_DUP_ENTRY") throw error;
          const [rows] = await connection.execute(
            "SELECT * FROM credit_card_bill_enquiries WHERE user_id = ? AND idempotency_key = ? FOR UPDATE",
            [enquiry.user_id, enquiry.idempotency_key],
          );
          if (!rows[0]) throw error;
          return { created: false, enquiry: mapEnquiry(rows[0]) };
        }
      });
    },
    async updateBillEnquiry(requestId, patch) {
      return transaction(async (connection) => {
        const [rows] = await connection.execute(
          "SELECT id, status FROM credit_card_bill_enquiries WHERE request_id = ? FOR UPDATE",
          [requestId],
        );
        if (!rows.length) return null;
        const status = ["PENDING", "COMPLETED", "FAILED", "UNKNOWN"].includes(
          patch.status,
        )
          ? monotonicEnquiryStatus(rows[0].status, patch.status)
          : rows[0].status;
        const snapshot = status === "COMPLETED" ? patch.snapshot : null;
        await connection.execute(
          "UPDATE credit_card_bill_enquiries SET status = ?, snapshot = COALESCE(?, snapshot), reconciliation_required = ? WHERE id = ?",
          [
            status,
            jsonParam(snapshot),
            Boolean(patch.reconciliation_required),
            rows[0].id,
          ],
        );
        const [updated] = await connection.execute(
          "SELECT * FROM credit_card_bill_enquiries WHERE id = ?",
          [rows[0].id],
        );
        return mapEnquiry(updated[0]);
      });
    },
    async findBillEnquiryForUser({ userId, enquiryId }) {
      const [rows] = await db.execute(
        "SELECT * FROM credit_card_bill_enquiries WHERE id = ? AND user_id = ? LIMIT 1",
        [enquiryId, userId],
      );
      return mapEnquiry(rows[0]);
    },
    async createBillEnquiry(enquiry) {
      return this.persistBillEnquiry(enquiry);
    },
    async findBillEnquiry({ requestId }) {
      return this.findBillEnquiryByRequestId(requestId);
    },
    async findBillEnquiryByRequestId(requestId) {
      const [rows] = await db.execute(
        "SELECT * FROM credit_card_bill_enquiries WHERE request_id = ? LIMIT 1",
        [requestId],
      );
      return mapEnquiry(rows[0]);
    },
    async findIdempotentBillPayment(scope) {
      const [rows] = await db.execute(
        "SELECT p.* FROM payment_transactions p JOIN credit_card_bill_payments b ON b.payment_transaction_id = p.id WHERE p.user_id = ? AND p.operation = ? AND p.idempotency_key = ? LIMIT 1",
        [scope.userId, scope.operation, scope.idempotencyKey],
      );
      return mapPayment(rows[0]);
    },
    async persistBillPayment(data) {
      const transactionData = {
        ...data,
        gateway: data.gateway || "CREDIT_CARD_BILL_UNCONFIGURED",
        intended_settlement_mode: "NOT_APPLICABLE",
      };
      const childSql =
        "INSERT INTO credit_card_bill_payments (payment_transaction_id, enquiry_id, user_id) VALUES (?, ?, ?)";
      const selectSql =
        "SELECT p.* FROM payment_transactions p JOIN credit_card_bill_payments b ON b.payment_transaction_id = p.id WHERE p.user_id = ? AND p.operation = ? AND p.idempotency_key = ? LIMIT 1";
      return persistProductChild({
        transactionData,
        gatewayFallback: "CREDIT_CARD_BILL_UNCONFIGURED",
        childSql,
        childValues: [data.enquiry_id, data.user_id],
        selectSql,
        selectValues: [data.user_id, data.operation, data.idempotency_key],
        resultKey: "payment",
      });
    },
    async createBillPayment(data) {
      return this.persistBillPayment(data);
    },
    async updateBillPayment(requestId, patch) {
      return transaction(async (connection) => {
        const [rows] = await connection.execute(
          "SELECT id, status FROM payment_transactions WHERE request_id = ? AND operation = 'CREDIT_CARD_BILL_2_PAYMENT' FOR UPDATE",
          [requestId],
        );
        if (!rows.length) return null;
        const next = monotonicProductStatus(rows[0].status, patch.status);
        await connection.execute(
          "UPDATE payment_transactions SET status = ?, provider_reference = ?, reconciliation_required = ? WHERE id = ?",
          [
            next,
            patch.provider_reference || null,
            Boolean(patch.reconciliation_required),
            rows[0].id,
          ],
        );
        const [updated] = await connection.execute(
          `${PAYMENT_SELECT} WHERE id = ?`,
          [rows[0].id],
        );
        return mapPayment(updated[0]);
      });
    },
    async findBillPaymentForUser({ userId, paymentId }) {
      const [rows] = await db.execute(
        "SELECT p.* FROM payment_transactions p JOIN credit_card_bill_payments b ON b.payment_transaction_id = p.id WHERE p.id = ? AND p.user_id = ? LIMIT 1",
        [paymentId, userId],
      );
      return mapPayment(rows[0]);
    },
  });
}

const MAX_WALLET_PAISE = 999999999999999999n;

// Serialize provider execution, expired-submission recovery, and admin
// reconciliation across processes using the same MySQL session lock.
async function withPayoutSubmissionLock(db, requestId, work, waitSeconds) {
  const name = digest(`payteam:dmt-submission:v1:${requestId}`);
  const connection = await db.getConnection();
  let acquired = false;
  let discard = false;
  try {
    let row;
    try {
      [[row]] = await connection.execute("SELECT GET_LOCK(?, ?) AS acquired", [name, waitSeconds]);
    } catch (error) {
      discard = true;
      throw error;
    }
    acquired = Number(row?.acquired) === 1;
    if (!acquired) throw conflict("Payout submission or reconciliation is in progress", "PAYOUT_SUBMISSION_IN_PROGRESS");
    return await work(connection);
  } finally {
    if (acquired) {
      try {
        const [[row]] = await connection.execute("SELECT RELEASE_LOCK(?) AS released", [name]);
        if (Number(row?.released) !== 1) discard = true;
      } catch { discard = true; }
    }
    if (discard) connection.destroy();
    else connection.release();
  }
}

async function payoutWrite(connection, sql, values) {
  const [result] = await connection.execute(sql, values);
  if (result.affectedRows !== 1)
    throw unavailable("Payout write did not affect exactly one row");
}

async function lockMainWallet(connection, userId) {
  const [[wallet]] = await connection.execute(
    "SELECT CAST(mainbalance AS CHAR) AS mainbalance FROM user_wallets WHERE user_id = CAST(? AS UNSIGNED) FOR UPDATE",
    [userId],
  );
  if (!wallet) throw unavailable("Customer wallet is not initialized");
  const balance = decimalToPaise(wallet.mainbalance);
  if (balance < 0n) throw unavailable("Customer wallet balance is invalid");
  return balance;
}

async function writePayoutWallet(
  connection,
  payout,
  before,
  after,
  amount,
  originalDebit = null,
) {
  await payoutWrite(
    connection,
    "UPDATE user_wallets SET mainbalance = ? WHERE user_id = CAST(? AS UNSIGNED) AND mainbalance = CAST(? AS DECIMAL(18,2))",
    [paiseToDecimal(after), payout.user_id, paiseToDecimal(before)],
  );
  const reason = originalDebit ? "PAYOUT_RELEASE" : "PAYOUT_DEBIT";
  await payoutWrite(
    connection,
    `INSERT INTO wallet_ledger_entries (user_id, wallet_balance_type, entry_type, amount,
    balance_before, balance_after, payout_id, related_entry_id, idempotency_key, reason)
    VALUES (?, 'MAIN', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      payout.user_id,
      originalDebit ? "CREDIT" : "DEBIT",
      paiseToDecimal(amount),
      paiseToDecimal(before),
      paiseToDecimal(after),
      payout.id,
      originalDebit,
      digest(
        `${payout.request_id}:${originalDebit ? "payout-release" : "payout-debit"}`,
      ),
      reason,
    ],
  );
  const [[entry]] = await connection.execute(
    "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
  );
  return entry.id;
}

async function payoutEvent(
  connection,
  payoutId,
  previous,
  next,
  reason,
  evidenceReference = null,
) {
  await payoutWrite(
    connection,
    `INSERT INTO payout_state_events (payout_id, previous_status, new_status, reason, evidence_reference)
    VALUES (?, ?, ?, ?, ?)`,
    [payoutId, previous, next, reason, evidenceReference],
  );
}

// Bind the immutable
// quote, encrypted contact and exact wallet debit to the original payout.
function fundedSubmissionKey(payout, snapshot, debitId, payload) {
  return fingerprintPayoutRecovery(hashIdempotencyPayload([
    payout.id, payout.request_id, payout.user_id, payout.beneficiary_id,
    payout.quote_id, payout.idempotency_payload_hash, payout.currency,
    payout.amount_paise, payout.total_debit_paise, snapshot, debitId,
    payload.toString("base64"),
  ]));
}

// Called under the payout and outbox locks. Never upgrade a legacy key on read.
async function requireProductionDispatch(connection, payout, dispatch, policy) {
  if (!Number(dispatch.isDmt) && !policy?.mode && getRuntimeEnvironment() !== "production") return;
  const [[row]] = await connection.execute(
    `SELECT q.snapshot, x.encrypted_payload, CAST(r.debit_entry_id AS CHAR) AS debitId,
       EXISTS (SELECT 1 FROM payout_state_events e WHERE e.payout_id=p.id
               AND e.reason='SUBMISSION_MAY_HAVE_STARTED') AS submitted
     FROM payouts p
     JOIN payout_quotes q ON q.id=p.quote_id AND q.user_id=p.user_id AND q.beneficiary_id=p.beneficiary_id
     JOIN dmt_payout_request_claims c ON c.user_id=p.user_id AND c.idempotency_key=p.idempotency_key
       AND c.quote_id=p.quote_id AND c.funding_mode='WALLET'
     JOIN dmt_payout_dispatch_details x ON x.payout_id=p.id AND x.user_id=p.user_id
     JOIN payout_reservations r ON r.payout_id=p.id AND r.user_id=p.user_id
       AND r.state='HELD' AND r.amount_paise=p.total_debit_paise
     WHERE p.id=CAST(? AS UNSIGNED) FOR SHARE`,
    [payout.id],
  );
  const snapshot = parseJson(row?.snapshot);
  const started = ["SUBMITTING", "UNCERTAIN"].includes(dispatch.state);
  if (
    snapshot?.fundingMode !== "WALLET" || snapshot.serviceId !== "DMT" ||
    Number(row.submitted) !== Number(started) ||
    Boolean(dispatch.submission_started_at) !== started ||
    (!started && (payout.provider_reference || payout.provider_utr ||
      Number(payout.reconciliation_required) !== 0 ||
      snapshot.transferMode !== policy?.mode || snapshot.policyRevision !== policy?.revision)) ||
    dispatch.submission_key !== fundedSubmissionKey(payout, snapshot, row.debitId, row.encrypted_payload)
  ) throw conflict("Payout requires individual review", "PAYOUT_RECOVERY_REVIEW");
}

async function lockPayoutDispatch(connection, requestId) {
  const [[payout]] = await connection.execute(
    `${PAYOUT_SELECT} WHERE request_id = ? FOR UPDATE`,
    [requestId],
  );
  if (!payout || payout.request_id !== requestId) throw new ApiError(404, "Payout not found", [], "NOT_FOUND");
  const [[dispatch]] = await connection.execute(
    `SELECT *, lease_until <= UTC_TIMESTAMP(3) AS expired,
      EXISTS (SELECT 1 FROM dmt_payout_dispatch_details d WHERE d.payout_id=payout_dispatch_outbox.payout_id) AS isDmt
    FROM payout_dispatch_outbox WHERE payout_id = CAST(? AS UNSIGNED) FOR UPDATE`,
    [payout.id],
  );
  if (!dispatch)
    throw conflict(
      "Payout has no durable dispatch history",
      "PAYOUT_DISPATCH_HISTORY_MISSING",
    );
  return {
    payout,
    dispatch: { ...dispatch, expired: Number(dispatch.expired) === 1 },
  };
}

async function savePayoutStatus(
  connection,
  payout,
  status,
  reason,
  evidenceReference = null,
) {
  const reconciliationRequired = Number(status === "UNKNOWN");
  await payoutWrite(
    connection,
    `UPDATE payouts SET status = ?, reconciliation_required = ? WHERE id = CAST(? AS UNSIGNED) AND status = ?`,
    [status, reconciliationRequired, payout.id, payout.status],
  );
  await payoutEvent(
    connection,
    payout.id,
    payout.status,
    status,
    reason,
    evidenceReference,
  );
  return { ...payout, status, reconciliation_required: reconciliationRequired };
}

async function finalizePayout(
  connection,
  payout,
  dispatch,
  status,
  reason,
  evidenceReference = null,
) {
  // Existing payout/outbox first, then wallet, reservation and ledger. Creation
  // locks the wallet first and only inserts new payout rows. It never locks a replay row.
  const before = await lockMainWallet(connection, payout.user_id);
  const [[reservation]] = await connection.execute(
    `SELECT CAST(amount_paise AS CHAR) AS amount_paise,
    CAST(debit_entry_id AS CHAR) AS debit_entry_id FROM payout_reservations WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'HELD' FOR UPDATE`,
    [payout.id],
  );
  if (
    !reservation ||
    reservation.amount_paise !==
      (payout.total_debit_paise ?? payout.amount_paise)
  )
    throw unavailable("Payout reservation could not be confirmed");
  if (status !== "SUCCESS") {
    const amount = storedPaise(reservation.amount_paise, "reservation amount");
    if (before + amount > MAX_WALLET_PAISE)
      throw unavailable("Payout release exceeds the wallet storage range");
    const eligibility = await readPayoutEligibility(
      connection,
      payout.user_id,
      before,
    );
    const restore =
      eligibility.complete &&
      !eligibility.disputed &&
      eligibility.heldByDebit.get(reservation.debit_entry_id) === amount;
    const releaseId = await writePayoutWallet(
      connection,
      payout,
      before,
      before + amount,
      amount,
      reservation.debit_entry_id,
    );
    await recordPayoutEligibility(connection, {
      userId: payout.user_id,
      kind: "PAYOUT_RELEASE",
      entryId: releaseId,
      delta: restore ? amount : 0n,
    });
  }
  await payoutWrite(
    connection,
    "UPDATE payout_reservations SET state = ? WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'HELD'",
    [status === "SUCCESS" ? "CONSUMED" : "RELEASED", payout.id],
  );
  await payoutWrite(
    connection,
    `UPDATE payout_dispatch_outbox SET state = 'CLOSED', lease_token = NULL, lease_until = NULL,
    final_evidence_reference = ? WHERE payout_id = CAST(? AS UNSIGNED) AND state = ?`,
    [evidenceReference, payout.id, dispatch.state],
  );
  const finalized = await savePayoutStatus(
    connection,
    payout,
    status,
    reason,
    evidenceReference,
  );
  return finalized;
}

async function settleAddMoney(connection, payment, input) {
  const credit = storedPaise(payment.wallet_credit_paise, "wallet credit");
  const cashback = storedPaise(payment.cashback_paise, "cashback");
  const points = storedPoints(payment.reward_points);
  const total = credit + cashback;
  if (total <= 0n || total > MAX_WALLET_PAISE)
    throw invalid(
      "Stored wallet credit amounts are invalid",
      "WALLET_CREDIT_AMOUNT_INVALID",
    );
  const [wallets] = await connection.execute(
    "SELECT mainbalance FROM user_wallets WHERE user_id = ? FOR UPDATE",
    [payment.user_id],
  );
  if (!wallets.length)
    throw unavailable(
      "Customer wallet is not initialized",
      "WALLET_UNAVAILABLE",
    );
  const before = decimalToPaise(wallets[0].mainbalance);
  const reserved = await activePayoutReservationPaise(
    connection,
    payment.user_id,
  );
  if (before < 0n || before + total + reserved > MAX_WALLET_PAISE)
    throw invalid(
      "Wallet balance is outside the supported range",
      "WALLET_BALANCE_INVALID",
    );
  let running = before;
  if (credit > 0n) {
    const after = running + credit;
    await connection.execute(
      `INSERT INTO wallet_ledger_entries
         (user_id, wallet_balance_type, entry_type, amount, balance_before, balance_after, payment_id,
          idempotency_key, reason, provider_reference)
       VALUES (?, 'MAIN', 'CREDIT', ?, ?, ?, ?, ?, 'ADD_MONEY_SETTLEMENT', ?)`,
      [
        payment.user_id,
        paiseToDecimal(credit),
        paiseToDecimal(running),
        paiseToDecimal(after),
        payment.id,
        digest(`${input.requestId}:add-money`),
        boundedText(input.utr, 255),
      ],
    );
    running = after;
  }
  if (cashback > 0n) {
    const after = running + cashback;
    await connection.execute(
      `INSERT INTO wallet_ledger_entries
         (user_id, wallet_balance_type, entry_type, amount, balance_before, balance_after, payment_id,
          idempotency_key, reason, provider_reference)
       VALUES (?, 'MAIN', 'CASHBACK', ?, ?, ?, ?, ?, 'ADD_MONEY_SETTLEMENT', ?)`,
      [
        payment.user_id,
        paiseToDecimal(cashback),
        paiseToDecimal(running),
        paiseToDecimal(after),
        payment.id,
        digest(`${input.requestId}:cashback`),
        boundedText(input.utr, 255),
      ],
    );
    running = after;
  }
  if (points > 0n) {
    await connection.execute(
      `INSERT INTO reward_ledger_entries (user_id, payment_id, entry_type, points, idempotency_key, reason)
       VALUES (?, ?, 'CREDIT', ?, ?, 'ADD_MONEY_SETTLEMENT')`,
      [
        payment.user_id,
        payment.id,
        points.toString(),
        digest(`${input.requestId}:reward-points`),
      ],
    );
  }
  await connection.execute(
    "UPDATE user_wallets SET mainbalance = ? WHERE user_id = ?",
    [paiseToDecimal(running), payment.user_id],
  );
  await connection.execute(
    `UPDATE payment_transactions SET status = 'SUCCESS', completed_at = UTC_TIMESTAMP(3), utr = ?, payment_method = ? WHERE id = ?`,
    [
      boundedText(input.utr, 255),
      boundedText(input.paymentMethod, 80),
      payment.id,
    ],
  );
  await connection.execute(
    `INSERT INTO payment_state_events (payment_id, previous_state, new_state, reason, metadata)
     VALUES (?, ?, 'SUCCESS', 'PROVIDER_SUCCESS_CALLBACK', ?)`,
    [
      payment.id,
      String(payment.status),
      jsonParam({ fingerprint: input.fingerprint }),
    ],
  );
  return {
    walletCreditPaise: credit.toString(),
    cashbackPaise: cashback.toString(),
    rewardPoints: points.toString(),
    balanceAfterPaise: running.toString(),
  };
}

function storedPaise(value, field) {
  const raw = String(value ?? "");
  if (!/^\d+$/.test(raw))
    throw invalid(`Stored ${field} is invalid`, "PAYMENT_AMOUNT_INVALID");
  return BigInt(raw);
}

function storedPoints(value) {
  const raw = String(value ?? "");
  if (!/^\d+$/.test(raw))
    throw invalid("Stored reward points are invalid", "PAYMENT_REWARD_INVALID");
  return BigInt(raw);
}

function decimalToPaise(value) {
  const raw = String(value ?? "").trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(raw))
    throw invalid("Stored wallet balance is invalid", "WALLET_BALANCE_INVALID");
  const negative = raw.startsWith("-");
  const [whole, fraction = ""] = raw.replace(/^-/, "").split(".");
  const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return negative ? -paise : paise;
}

function paiseToDecimal(value) {
  const sign = value < 0n ? "-" : "";
  const magnitude = value < 0n ? -value : value;
  return `${sign}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, "0")}`;
}

function mapSchemeManagedPayment(row) {
  if (!row) return null;
  return {
    ...row,
    requested_amount_paise: String(row.requested_amount_paise),
    payable_amount_paise: String(row.payable_amount_paise),
    wallet_credit_paise: String(row.wallet_credit_paise),
    cashback_paise: String(row.cashback_paise),
    reward_points: String(row.reward_points),
    charge_snapshot: parseJson(row.charge_snapshot),
    calculation_snapshot: parseJson(row.calculation_snapshot),
    provider_response: parseJson(row.provider_response),
    id: String(row.id),
    idempotency_payload_hash: row.idempotency_payload_hash,
  };
}

function mapPayment(row) {
  if (!row) return null;
  const result = {
    ...row,
    amount_paise: row.amount_paise == null ? null : String(row.amount_paise),
    settlement_amount_paise:
      row.settlement_amount_paise == null
        ? null
        : String(row.settlement_amount_paise),
  };
  for (const field of JSON_FIELDS) result[field] = parseJson(row[field]);
  result.charges = result.charges_snapshot;
  return result;
}

function mapEnquiry(row) {
  return row ? { ...row, snapshot: parseJson(row.snapshot) } : null;
}
function parseJson(value) {
  if (value == null || typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
function jsonParam(value) {
  return value == null ? null : JSON.stringify(value);
}
function digest(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}
function boundedText(value, max) {
  return typeof value === "string" ? value.slice(0, max) : null;
}
function safeReconciliationResult(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = {};
  if (typeof value.status === "string" && /^[A-Z_]{1,32}$/.test(value.status))
    result.status = value.status;
  if (typeof value.matched === "boolean") result.matched = value.matched;
  if (
    typeof value.amountPaise === "string" &&
    /^\d{1,20}$/.test(value.amountPaise)
  )
    result.amountPaise = value.amountPaise;
  if (
    [
      "UNCONFIRMED",
      "SETTLEMENT_PENDING",
      "SETTLED",
      "SETTLEMENT_FAILED",
    ].includes(value.settlementStatus)
  )
    result.settlementStatus = value.settlementStatus;
  return result;
}
function monotonicProductStatus(current, incoming) {
  if (!["PENDING", "UNKNOWN", "SUCCESS", "FAILED"].includes(incoming))
    throw invalid("Invalid product transaction status");
  if (current === "SUCCESS" || current === "FAILED") return current;
  return incoming;
}
function monotonicEnquiryStatus(current, incoming) {
  if (current === "COMPLETED" || current === "FAILED") return current;
  if (incoming === "UNKNOWN") return current;
  return incoming;
}
function transitionSettlement(current, incoming) {
  if (["SETTLED", "SETTLEMENT_FAILED"].includes(current)) return current;
  if (incoming === "UNCONFIRMED") return current;
  return incoming;
}
function guardDatabaseErrors(raw) {
  const guarded = {
    execute: (...args) => guardedCall(() => raw.execute(...args)),
    getConnection: async () => {
      const connection = await guardedCall(() => raw.getConnection());
      return new Proxy(connection, {
        get(target, property) {
          const value = Reflect.get(target, property);
          if (
            property === "execute" ||
            property === "query" ||
            property === "beginTransaction" ||
            property === "commit" ||
            property === "rollback"
          ) {
            return (...args) => guardedCall(() => value.apply(target, args));
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
  return guarded;
}
async function guardedCall(work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError || error.code === "ER_DUP_ENTRY") throw error;
    throw unavailable(
      "Payment database is unavailable or its required schema is not initialized",
    );
  }
}

export { createMysqlPaymentRepository, mapPayment, mapEnquiry };
export default createMysqlPaymentRepository;
