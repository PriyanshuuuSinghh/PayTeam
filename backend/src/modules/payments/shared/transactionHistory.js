import pool from "../../../config/db.js";
import { invalid } from "../payment.errors.js";

const PAGE_SIZE = 20;

export function parseHistoryOffset(value) {
  if (value === undefined) return 0;
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw invalid("Invalid transaction history offset");
  }
  return Number(value);
}

function decimal(paise) {
  const value = BigInt(paise);
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function payoutHistoryRows(includeLegacy = false) {
  return `SELECT 'DMT_WALLET' AS source, CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
    p.status, CAST(COALESCE(p.total_debit_paise,p.amount_paise) AS CHAR) AS amountPaise,
    CAST(p.amount_paise AS CHAR) AS transferAmountPaise, p.created_at AS createdAt, p.reconciliation_required AS needsReconciliation
    FROM payouts p ${includeLegacy ? "" : "JOIN dmt_payout_dispatch_details d ON d.payout_id=p.id AND d.user_id=p.user_id"}
    WHERE p.user_id=CAST(? AS UNSIGNED)
    UNION ALL
    SELECT 'DMT_DEVELOPMENT' AS source, CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
    p.status, CAST(p.amount_paise+p.fee_paise AS CHAR) AS amountPaise,
    CAST(p.amount_paise AS CHAR) AS transferAmountPaise, p.created_at AS createdAt, p.reconciliation_required AS needsReconciliation
    FROM dmt_dev_unfunded_payouts p WHERE p.user_id=CAST(? AS UNSIGNED)`;
}

export async function readRecentPayouts(db, userId) {
  const [rows] = await db.execute(`SELECT source, id, requestId, status, transferAmountPaise AS amountPaise, createdAt
    FROM (${payoutHistoryRows(true)}) history
    ORDER BY createdAt DESC, source, CAST(id AS UNSIGNED) DESC LIMIT 3`, [userId, userId]);
  return rows;
}

export function createTransactionHistory({ db = pool } = {}) {
  return async function list({ userId, offset = 0, payoutsOnly = false }) {
    if (!/^[1-9]\d{0,19}$/.test(String(userId)) || !Number.isSafeInteger(offset) || offset < 0) {
      throw invalid("Invalid transaction history request");
    }
    // The filtered payout view also includes legacy wallet-funded records.
    // Source and ID together identify the receipt across the payout tables.
    const sources = payoutsOnly ? payoutHistoryRows(true) : `
      SELECT 'ADD_MONEY' AS source, CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
        p.status, CAST(p.requested_amount_paise AS CHAR) AS amountPaise, NULL AS transferAmountPaise, p.created_at AS createdAt,
        NULL AS needsReconciliation
        FROM payment_transactions p WHERE p.user_id=CAST(? AS UNSIGNED)
      UNION ALL
      ${payoutHistoryRows()}`;
    const owners = payoutsOnly ? [userId, userId] : [userId, userId, userId];
    const [rows] = await db.execute(`SELECT source, id, requestId, status, amountPaise, transferAmountPaise, createdAt, needsReconciliation
      FROM (${sources}) history ORDER BY createdAt DESC, source, CAST(id AS UNSIGNED) DESC LIMIT ? OFFSET ?`,
    [...owners, PAGE_SIZE + 1, offset]);
    return { items: rows.slice(0, PAGE_SIZE).map(row => ({ source: row.source, id: row.id,
      requestId: row.requestId, status: row.status, amount: decimal(row.amountPaise),
      ...(row.transferAmountPaise == null ? {} : { transferAmount: decimal(row.transferAmountPaise) }),
      ...(Number(row.needsReconciliation) === 1 ? { reconciliation_required: true } : {}),
      createdAt: row.createdAt })),
    nextOffset: rows.length > PAGE_SIZE ? offset + PAGE_SIZE : null };
  };
}
