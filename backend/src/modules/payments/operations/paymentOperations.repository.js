import ApiError from "../../../utils/ApiError.js";
import { invalid } from "../payment.errors.js";
import { digest } from "../paymentPersistenceValues.js";
import { PAYMENT_SELECT, insertPayment, jsonParam, mapPayment } from "./paymentTransactionPersistence.js";

export function createPaymentOperationsRepository({ db, transaction }) {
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

  return Object.freeze({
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
  });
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

function transitionSettlement(current, incoming) {
  if (["SETTLED", "SETTLEMENT_FAILED"].includes(current)) return current;
  if (incoming === "UNCONFIRMED") return current;
  return incoming;
}
