import pool from "../../../config/db.js";
import { invalid } from "../payment.errors.js";

const PAGE_SIZE = 20;

function decimal(paise) {
  const value = BigInt(paise);
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function payoutHistoryRows(includeLegacy = false, recentOnly = false) {
  const wallet = `SELECT 'DMT_WALLET' AS source, CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
    p.status, CAST(COALESCE(p.total_debit_paise,p.amount_paise) AS CHAR) AS amountPaise,
    CAST(p.amount_paise AS CHAR) AS transferAmountPaise, p.created_at AS createdAt
    FROM payouts p ${includeLegacy ? "" : "JOIN dmt_payout_dispatch_details d ON d.payout_id=p.id AND d.user_id=p.user_id"}
    WHERE p.user_id=CAST(? AS UNSIGNED)`;
  const development = `SELECT 'DMT_DEVELOPMENT' AS source, CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
    p.status, CAST(p.amount_paise+p.fee_paise AS CHAR) AS amountPaise,
    CAST(p.amount_paise AS CHAR) AS transferAmountPaise, p.created_at AS createdAt
    FROM dmt_dev_unfunded_payouts p WHERE p.user_id=CAST(? AS UNSIGNED)`;
  // Each source contributes at most three candidates to the combined top three.
  // Within a source, numeric ID is the same tie-breaker used by the outer query.
  if (recentOnly) {
    const topThree = (sql) =>
      `(${sql} ORDER BY p.created_at DESC, p.id DESC LIMIT 3)`;
    return `${topThree(wallet)} UNION ALL ${topThree(development)}`;
  }
  return `${wallet} UNION ALL ${development}`;
}

export async function readRecentPayouts(db, userId) {
  const [rows] = await db.execute(
    `SELECT source, id, requestId, status, transferAmountPaise AS amountPaise, createdAt
    FROM (${payoutHistoryRows(true, true)}) history
    ORDER BY createdAt DESC, source, CAST(id AS UNSIGNED) DESC LIMIT 3`,
    [userId, userId],
  );
  return rows;
}

export function createTransactionHistory({ db = pool } = {}) {
  return async function list({ userId, offset = 0 }) {
    if (
      !/^[1-9]\d{0,19}$/.test(String(userId)) ||
      BigInt(userId) > 18446744073709551615n ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > Number.MAX_SAFE_INTEGER - PAGE_SIZE
    ) {
      throw invalid("Invalid transaction history request");
    }
    // The payout tables use independent ID sequences. Source and ID together
    // identify a receipt; only DMT funded payouts have dispatch details.
    const [rows] = await db.execute(
      `SELECT source, id, requestId, status, amountPaise, transferAmountPaise, createdAt FROM (
      SELECT 'ADD_MONEY' AS source, CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
        p.status, CAST(p.requested_amount_paise AS CHAR) AS amountPaise, NULL AS transferAmountPaise, p.created_at AS createdAt
        FROM payment_transactions p WHERE p.user_id=CAST(? AS UNSIGNED)
      UNION ALL
      ${payoutHistoryRows()}
      UNION ALL
      SELECT 'BBPS' AS source, CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
        p.status, CAST(p.bill_paise AS CHAR) AS amountPaise, NULL AS transferAmountPaise, p.created_at AS createdAt
        FROM bbps_orders p WHERE p.user_id=CAST(? AS UNSIGNED)
    ) history ORDER BY createdAt DESC, source, CAST(id AS UNSIGNED) DESC LIMIT ? OFFSET ?`,
      [userId, userId, userId, userId, PAGE_SIZE + 1, offset],
    );
    return {
      items: rows
        .slice(0, PAGE_SIZE)
        .map((row) => ({
          source: row.source,
          id: row.id,
          requestId: row.requestId,
          status: row.status,
          amount: decimal(row.amountPaise),
          ...(row.transferAmountPaise == null
            ? {}
            : { transferAmount: decimal(row.transferAmountPaise) }),
          createdAt: row.createdAt,
        })),
      nextOffset: rows.length > PAGE_SIZE ? offset + PAGE_SIZE : null,
    };
  };
}
