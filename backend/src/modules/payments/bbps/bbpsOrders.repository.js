import { createHash } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import pool from "../../../config/db.js";
import { requireFinancialKyc } from "../../kyc/financialEligibility.js";
import { resolveBbpsPricingOnConnection } from "./bbps.repository.js";
import { coinsReceiptFields, coinsReceiptFlags } from "../coins/coins.service.js";
import {
  assertSufficientCustomerBalance,
  quoteCreditCardBill,
} from "./bbpsPricing.js";
import { formatPaise, decimalToUnits } from "../money.js";
import { readPayoutEligibility, requirePayoutEligibility } from "../payout/financial/payoutEligibility.js";
import {
  assertIdempotencyPayloadMatches,
  hashIdempotencyPayload,
} from "../paymentIdempotency.js";

const unavailable = () =>
  new ApiError(
    503,
    "BBPS order persistence is temporarily unavailable",
    [],
    "BBPS_ORDER_UNAVAILABLE",
  );
const conflict = (message, code) => new ApiError(409, message, [], code);
const fields = `CAST(id AS CHAR) AS id, request_id, CAST(user_id AS CHAR) AS user_id, enquiry_id,
  idempotency_payload_hash, status, CAST(bill_paise AS CHAR) AS bill_paise,
  CAST(charge_paise AS CHAR) AS charge_paise, CAST(payable_paise AS CHAR) AS payable_paise,
  CAST(coins_earned AS CHAR) AS coins_earned, ${coinsReceiptFields("BBPS")}, provider_reference, provider_operator_reference, created_at, completed_at, failure_evidence_hash, refunded_at`;

function walletPaise(value) {
  if (typeof value !== "string" || !/^\d{1,16}\.\d{2}$/.test(value))
    throw unavailable();
  return decimalToUnits(value, 2);
}

export function availableMain(wallet) {
  const balance = walletPaise(wallet?.balance),
    locked = walletPaise(wallet?.locked);
  if (locked > balance) throw unavailable();
  // Payout reservations are already deducted from mainbalance; do not double count.
  return { balance, available: balance - locked };
}

export function assertCurrentQuote(snapshot, configuration) {
  const current = quoteCreditCardBill(
    formatPaise(snapshot.quote.billPaise),
    configuration.pricing,
  );
  if (
    snapshot.schemeId !== configuration.schemeId ||
    snapshot.versionId !== configuration.versionId ||
    snapshot.operatorId !== configuration.operatorId ||
    hashIdempotencyPayload(current) !== hashIdempotencyPayload(snapshot.quote)
  )
    throw conflict(
      "Credit card pricing changed. Fetch the bill again.",
      "BBPS_QUOTE_CHANGED",
    );
}

export function projectBbpsOrder(row) {
  if (!row) return null;
  return {
    orderId: row.request_id,
    status: row.status,
    billAmount: formatPaise(row.bill_paise),
    serviceCharge: formatPaise(row.charge_paise),
    customerPayable: formatPaise(row.payable_paise),
    coinsCredited: row.status === "SUCCESS" ? row.coins_earned : "0.000000",
    coinsEarned: row.coins_earned ?? "0.000000",
    ...coinsReceiptFlags(row),
    providerReference: row.status === "SUCCESS" ? row.provider_reference : null,
    bankReference:
      row.status === "SUCCESS" ? row.provider_operator_reference : null,
    reconciliationRequired: row.status === "PENDING" || row.status === "FAILED",
    refundedAt: row.refunded_at ?? null,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

export function createBbpsOrdersRepository({
  db = pool,
  resolvePricing = resolveBbpsPricingOnConnection,
  checkKyc = requireFinancialKyc,
} = {}) {
  async function transaction(work) {
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const result = await work(conn);
      await conn.commit();
      return result;
    } catch (error) {
      try {
        await conn.rollback();
      } catch {
        conn.destroy();
      }
      if (error instanceof ApiError) throw error;
      if (error?.code === "ER_DUP_ENTRY")
        throw conflict(
          "This bill already has a payment or is being processed. Check transaction history.",
          "BBPS_ORDER_EXISTS",
        );
      throw unavailable();
    } finally {
      conn.release();
    }
  }
  async function row(conn, sql, args) {
    const [[result]] = await conn.execute(sql, args);
    return result ?? null;
  }
  async function write(conn, sql, args) {
    const [result] = await conn.execute(sql, args);
    if (result.affectedRows !== 1) throw unavailable();
  }
  const wallet = (conn, userId, lock = false) =>
    row(
      conn,
      `SELECT CAST(mainbalance AS CHAR) AS balance, CAST(lockamount AS CHAR) AS locked
     FROM user_wallets WHERE user_id=CAST(? AS UNSIGNED)${lock ? " FOR UPDATE" : ""}`,
      [userId],
    );
  async function lookup(conn, userId, key, enquiryId, lock = false) {
    const [rows] = await conn.execute(
      `SELECT ${fields} FROM bbps_orders WHERE user_id=CAST(? AS UNSIGNED)
       AND (idempotency_key=? OR enquiry_id=?) LIMIT 2${lock ? " FOR UPDATE" : ""}`,
      [userId, key, enquiryId],
    );
    if (rows.length > 1)
      throw conflict(
        "Payment reference already used",
        "IDEMPOTENCY_KEY_REUSED",
      );
    return rows[0] ?? null;
  }
  const findOrder = (conn, orderId, userId, lock = false) =>
    row(
      conn,
      `SELECT ${fields} FROM bbps_orders WHERE request_id=?${userId === undefined ? "" : " AND user_id=CAST(? AS UNSIGNED)"}${lock ? " FOR UPDATE" : ""}`,
      userId === undefined ? [orderId] : [orderId, userId],
    );

  async function reserve({
    userId,
    idempotencyKey,
    payloadHash,
    snapshot,
    enquiryId,
    requestId,
    fetchHash,
    validUntil,
  }) {
    return transaction(async (conn) => {
      // Lock the service configuration while revalidating the customer.
      // No provider I/O or merchant balance reservation belongs in this transaction.
      const service = await row(
        conn,
        "SELECT id FROM services WHERE code='BBPS' AND status=1 FOR UPDATE",
        [],
      );
      if (!service)
        throw conflict("BBPS is unavailable", "BBPS_SCHEME_INACTIVE");
      const old = await lookup(conn, userId, idempotencyKey, enquiryId, true);
      if (old) {
        assertIdempotencyPayloadMatches(old, payloadHash);
        return { created: false, order: old };
      }
      // Reject a different enquiry for the same card before debiting the wallet.
      const active = await row(
        conn,
        "SELECT id FROM bbps_orders WHERE user_id=? AND active_card_binding=? FOR UPDATE",
        [userId, snapshot.binding],
      );
      if (active)
        throw conflict(
          "A payment for this card is pending. Check transaction history.",
          "BBPS_ORDER_EXISTS",
        );
      // Check existing customer authorization and current pricing again under lock.
      const account = await row(
        conn,
        `SELECT u.id FROM users u JOIN kyc_cases k ON k.user_id=u.id AND k.status='approved'
         WHERE u.id=CAST(? AS UNSIGNED) AND u.role_id=2 AND u.status='active' FOR SHARE`,
        [userId],
      );
      if (!account)
        throw new ApiError(
          403,
          "Customer KYC approval required",
          [],
          "FINANCIAL_KYC_REQUIRED",
        );
      await checkKyc(conn, userId);
      const configuration = await resolvePricing(userId, conn, { lock: true });
      assertCurrentQuote(snapshot, configuration);
      const { balance, available } = availableMain(
        await wallet(conn, userId, true),
      );
      const quote = snapshot.quote;
      assertSufficientCustomerBalance(quote, available);
      // Use the same proven funds as payout, under the MAIN wallet lock.
      // A manually edited balance or disputed ledger must never fund a bill.
      const eligibility = await readPayoutEligibility(conn, userId, balance);
      requirePayoutEligibility(eligibility);
      assertSufficientCustomerBalance(quote, eligibility.available);
      // Use database UTC, after all waiting and wallet checks.
      const beforeExpiry = await row(
        conn,
        "SELECT UTC_TIMESTAMP(3)<CAST(? AS DATETIME(3)) AS valid",
        [new Date(validUntil).toISOString().slice(0, 23).replace("T", " ")],
      );
      if (Number(beforeExpiry?.valid) !== 1)
        throw conflict(
          "Bill enquiry expired. Fetch the bill again.",
          "BBPS_ENQUIRY_EXPIRED",
        );
      await write(
        conn,
        `INSERT INTO bbps_orders (request_id,user_id,enquiry_id,idempotency_key,idempotency_payload_hash,
          fetch_reference_hash,card_binding,opcode,scheme_id,scheme_version_id,operator_id,
          bill_paise,charge_paise,payable_paise,provider_fee_paise,coins_earned,next_status_at,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))`,
        [
          requestId,
          userId,
          enquiryId,
          idempotencyKey,
          payloadHash,
          fetchHash,
          snapshot.binding,
          snapshot.opcode,
          snapshot.schemeId,
          snapshot.versionId,
          snapshot.operatorId,
          quote.billPaise,
          quote.serviceChargePaise,
          quote.customerPayablePaise,
          quote.providerFeePaise,
          quote.coinsEarned,
        ],
      );
      const order = await findOrder(conn, requestId, userId, true);
      if (!order) throw unavailable();
      const total = BigInt(quote.customerPayablePaise),
        after = balance - total;
      await write(
        conn,
        `UPDATE user_wallets SET mainbalance=? WHERE user_id=CAST(? AS UNSIGNED)
        AND mainbalance=CAST(? AS DECIMAL(18,2)) AND lockamount<=CAST(? AS DECIMAL(18,2))`,
        [formatPaise(after), userId, formatPaise(balance), formatPaise(after)],
      );
      // Migration 022's existing ledger trigger consumes proven payout eligibility
      // for this MAIN debit. Never separately credit/debit that journal here.
      await write(
        conn,
        `INSERT INTO wallet_ledger_entries
        (user_id,wallet_balance_type,entry_type,amount,balance_before,balance_after,bbps_order_id,idempotency_key,reason)
        VALUES (?,'MAIN','DEBIT',?,?,?,?,?,'BBPS_RESERVATION')`,
        [
          userId,
          formatPaise(total),
          formatPaise(balance),
          formatPaise(after),
          order.id,
          `bbps:debit:${requestId}`,
        ],
      );
      return { created: true, order };
    });
  }

  async function claimStatus(orderId, amountPaise) {
    // Current read + atomic due claim. No re-submission or refund on timeout.
    const [changed] = await db.execute(
      `UPDATE bbps_orders SET next_status_at=UTC_TIMESTAMP(3)+INTERVAL 90 SECOND
        WHERE request_id=? AND bill_paise=CAST(? AS UNSIGNED)
          AND status='PENDING' AND next_status_at<=UTC_TIMESTAMP(3)`,
      [orderId, amountPaise.toString()],
    );
    return changed.affectedRows === 1;
  }

  async function settleSuccess(orderId, outcome) {
    if (
      outcome?.status !== "SUCCESS" ||
      ![outcome.providerReference, outcome.providerOperatorReference].every(
        (v) => typeof v === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(v),
      )
    )
      throw unavailable();
    return transaction(async (conn) => {
      const order = await findOrder(conn, orderId, undefined, true);
      if (!order) throw unavailable();
      if (order.status === "SUCCESS") {
        if (
          order.provider_reference !== outcome.providerReference ||
          order.provider_operator_reference !==
            outcome.providerOperatorReference
        )
          throw conflict(
            "Provider references require review",
            "BBPS_REFERENCE_CONFLICT",
          );
        return order;
      }
      if (order.status !== "PENDING")
        throw conflict("Order is not pending", "BBPS_REFERENCE_CONFLICT");
      const debit = await row(
        conn,
        `SELECT CAST(amount AS CHAR) AS amount FROM wallet_ledger_entries
        WHERE bbps_order_id=? AND user_id=? AND entry_type='DEBIT' FOR SHARE`,
        [order.id, order.user_id],
      );
      if (walletPaise(debit?.amount) !== BigInt(order.payable_paise))
        throw unavailable();
      if (decimalToUnits(order.coins_earned, 6) > 0n)
        await write(
          conn,
          `INSERT INTO coin_ledger_entries
          (user_id,bbps_order_id,entry_type,coins,idempotency_key,reason) VALUES (?,?,'CREDIT',?,?,'BBPS_SUCCESS')`,
          [
            order.user_id,
            order.id,
            order.coins_earned,
            `bbps:coins:${orderId}`,
          ],
        );
      await write(
        conn,
        `UPDATE bbps_orders SET status='SUCCESS',provider_reference=?,provider_operator_reference=?,
        completed_at=UTC_TIMESTAMP(3) WHERE id=? AND status='PENDING'`,
        [
          outcome.providerReference,
          outcome.providerOperatorReference,
          order.id,
        ],
      );
      return findOrder(conn, orderId, undefined, true);
    });
  }

  // Internal normalized evidence, not a client body or a webhook claim.
  // The current Inspay adapter cannot establish final failure yet.
  async function settleFailure(orderId, outcome) {
    if (outcome?.status !== "FAILED" || outcome.orderId !== orderId ||
        typeof outcome.amountPaise !== "bigint" ||
        typeof outcome.evidenceReference !== "string" ||
        !/^[A-Za-z0-9_.:/-]{1,128}$/.test(outcome.evidenceReference))
      throw unavailable();
    const evidence = createHash("sha256")
      .update(JSON.stringify([orderId, outcome.amountPaise.toString(), outcome.evidenceReference]))
      .digest("hex");
    return transaction(async (conn) => {
      const order = await findOrder(conn, orderId, undefined, true);
      if (!order || BigInt(order.bill_paise) !== outcome.amountPaise) throw unavailable();
      if (["FAILED", "REFUNDED"].includes(order.status) && order.failure_evidence_hash === evidence)
        return order;
      if (order.status !== "PENDING")
        throw conflict("Provider outcome requires review", "BBPS_REFERENCE_CONFLICT");
      await write(conn, `UPDATE bbps_orders SET status='FAILED',failure_evidence_hash=?,completed_at=UTC_TIMESTAMP(3)
        WHERE id=? AND status='PENDING'`, [evidence, order.id]);
      return findOrder(conn, orderId, undefined, true);
    });
  }

  // Admin approval can only credit the exact original debit of a verified failure.
  // No caller amount, manual status override, or implicit retry is accepted.
  async function refundFailed(orderId, adminId) {
    return transaction(async (conn) => {
      const admin = await row(conn, `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
        WHERE u.id=CAST(? AS UNSIGNED) AND u.status='active' AND r.slug='AD' FOR SHARE`, [adminId]);
      if (!admin) throw new ApiError(403, "Admin access required", [], "FORBIDDEN");
      const order = await findOrder(conn, orderId, undefined, true);
      if (!order) throw new ApiError(404, "BBPS order not found", [], "NOT_FOUND");
      if (order.status === "REFUNDED") return order;
      if (order.status !== "FAILED" || !order.failure_evidence_hash)
        throw conflict("A verified final failure is required before refund", "BBPS_REFUND_NOT_ALLOWED");
      const { balance } = availableMain(await wallet(conn, order.user_id, true));
      const debit = await row(conn, `SELECT CAST(id AS CHAR) AS id, CAST(amount AS CHAR) AS amount
        FROM wallet_ledger_entries WHERE bbps_order_id=? AND user_id=? AND wallet_balance_type='MAIN'
        AND entry_type='DEBIT' AND reason='BBPS_RESERVATION' FOR SHARE`, [order.id, order.user_id]);
      const total = BigInt(order.payable_paise);
      if (!debit || walletPaise(debit.amount) !== total) throw unavailable();
      const original = await row(conn, `SELECT CAST(delta_paise AS CHAR) AS delta FROM payout_eligibility_events
        WHERE user_id=? AND ledger_entry_id=? AND kind='MAIN_DEBIT' FOR SHARE`, [order.user_id, debit.id]);
      if (!original || !/^-?\d+$/.test(original.delta)) throw unavailable();
      const restored = -BigInt(original.delta);
      if (restored < 0n || restored > total) throw unavailable();
      const after = balance + total;
      if (after > 999999999999999999n) throw unavailable();
      await write(conn, `UPDATE user_wallets SET mainbalance=? WHERE user_id=CAST(? AS UNSIGNED)
        AND mainbalance=CAST(? AS DECIMAL(18,2))`, [formatPaise(after), order.user_id, formatPaise(balance)]);
      await write(conn, `INSERT INTO wallet_ledger_entries
        (user_id,wallet_balance_type,entry_type,amount,balance_before,balance_after,bbps_order_id,related_entry_id,idempotency_key,reason)
        VALUES (?,'MAIN','CREDIT',?,?,?,?,?,?,'BBPS_REFUND')`,
        [order.user_id, formatPaise(total), formatPaise(balance), formatPaise(after), order.id, debit.id, `bbps:refund:${orderId}`]);
      const credit = await row(conn, `SELECT CAST(id AS CHAR) AS id FROM wallet_ledger_entries
        WHERE bbps_order_id=? AND user_id=? AND entry_type='CREDIT' FOR SHARE`, [order.id, order.user_id]);
      if (!credit) throw unavailable();
      await write(conn, `INSERT INTO payout_eligibility_events (user_id,kind,ledger_entry_id,delta_paise,event_key)
        VALUES (?,'BBPS_REFUND',?,?,?)`, [order.user_id, credit.id, restored.toString(), `bbps-refund:${credit.id}`]);
      await write(conn, `UPDATE bbps_orders SET status='REFUNDED',refunded_at=UTC_TIMESTAMP(3),refunded_by=?
        WHERE id=? AND status='FAILED'`, [adminId, order.id]);
      return findOrder(conn, orderId, undefined, true);
    });
  }

  return Object.freeze({
    findReplay: (userId, key, enquiryId) => lookup(db, userId, key, enquiryId),
    getOrder: (userId, orderId) => findOrder(db, orderId, userId),
    async availableWallet(userId) {
      return availableMain(await wallet(db, userId)).available;
    },
    reserve,
    claimStatus,
    settleSuccess,
    settleFailure,
    refundFailed,
    getAdminOrder: (orderId) => findOrder(db, orderId, undefined),
    async dueOrders() {
      const [rows] = await db.execute(`SELECT ${fields} FROM bbps_orders
        WHERE status='PENDING' AND next_status_at<=UTC_TIMESTAMP(3) ORDER BY next_status_at,id LIMIT 10`);
      return rows;
    },
  });
}

