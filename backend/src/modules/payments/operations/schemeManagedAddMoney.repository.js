import { conflict, invalid, unavailable } from "../payment.errors.js";
import { MAX_WALLET_PAISE, decimalToPaise, digest, paiseToDecimal, parseJson, storedPaise } from "../paymentPersistenceValues.js";
import { activePayoutReservationPaise } from "../payout/payoutWallet.js";
import { jsonParam } from "./paymentTransactionPersistence.js";

export function createSchemeManagedAddMoneyRepository({ db, transaction }) {
  return Object.freeze({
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
  });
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

function storedPoints(value) {
  const raw = String(value ?? "");
  if (!/^\d+$/.test(raw))
    throw invalid("Stored reward points are invalid", "PAYMENT_REWARD_INVALID");
  return BigInt(raw);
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

function boundedText(value, max) {
  return typeof value === "string" ? value.slice(0, max) : null;
}
