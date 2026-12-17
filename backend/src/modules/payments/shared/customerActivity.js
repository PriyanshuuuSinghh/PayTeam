import ApiError from "../../../utils/ApiError.js";

const PAGE_SIZE = 20;
const MAX_ID = 18446744073709551615n;
const validId = (value) =>
  typeof value === "string" &&
  /^[1-9]\d{0,19}$/.test(value) &&
  BigInt(value) <= MAX_ID;
const kinds = new Set(["payin", "payout", "ledger"]);

// One bounded, owner-scoped page. No provider calls or financial mutations.
export function createCustomerActivityReader({
  db,
  authorize,
  gatewayCodes,
  paymentFields,
  projectPayment,
}) {
  return async function read({ userId, kind, before }) {
    if (!validId(userId)) throw new ApiError(401, "Authentication required");
    if (!kinds.has(kind) || (before !== undefined && !validId(before)))
      throw new ApiError(400, "Invalid activity page");
    await authorize(userId);
    const cursorSql =
      before === undefined ? "" : " AND id < CAST(CAST(? AS CHAR) AS UNSIGNED)";
    const ownerSql = "user_id=CAST(CAST(? AS CHAR) AS UNSIGNED)";
    const tail = `${cursorSql} ORDER BY id DESC LIMIT ${PAGE_SIZE + 1}`;
    const args = [userId, ...(before === undefined ? [] : [before])];
    let rows;
    if (kind === "payin") {
      [rows] = await db.execute(
        `SELECT ${paymentFields} FROM payment_transactions WHERE ${ownerSql} AND gateway_code IN (${gatewayCodes.map(() => "?").join(",")})${tail}`,
        [userId, ...gatewayCodes, ...args.slice(1)],
      );
    } else if (kind === "payout") {
      [rows] = await db.execute(
        `SELECT CAST(id AS CHAR) AS id, request_id, CAST(amount_paise AS CHAR) AS amountPaise, status, reconciliation_required, created_at AS createdAt FROM payouts WHERE ${ownerSql}${tail}`,
        args,
      );
    } else {
      [rows] = await db.execute(
        `SELECT CAST(id AS CHAR) AS id, entry_type AS entryType, CAST(amount AS CHAR) AS amount, CAST(balance_before AS CHAR) AS balanceBefore, CAST(balance_after AS CHAR) AS balanceAfter, CASE WHEN payment_id IS NOT NULL THEN 'payin' WHEN payout_id IS NOT NULL THEN 'payout' WHEN verification_attempt_id IS NOT NULL THEN 'verification' WHEN bbps_order_id IS NOT NULL THEN 'bbps' ELSE 'other' END AS source, created_at AS createdAt FROM wallet_ledger_entries WHERE ${ownerSql}${tail}`,
        args,
      );
    }
    const page = rows.slice(0, PAGE_SIZE);
    const items = page.map((row) => {
      if (kind === "payin") {
        const p = projectPayment(row);
        // Deliberately omit checkout URLs, provider payloads, pricing snapshots and keys.
        return {
          id: row.id,
          requestId: p.request_id,
          gateway: p.gateway,
          amount: p.amount,
          status: p.status,
          providerStatus: p.providerStatus,
          settlementType: p.settlementType,
          settlementStatus: p.settlementStatus,
          walletCredited: p.walletCredited,
          walletCredit: p.walletCredit,
          checkoutIssued: p.checkoutIssued === true,
          reconciliation_required: p.reconciliation_required,
          createdAt: p.createdAt,
        };
      }
      if (kind === "payout") {
        const paise = BigInt(row.amountPaise);
        return {
          id: row.id,
          requestId: row.request_id,
          amount: `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`,
          status: row.status,
          reconciliation_required: Boolean(Number(row.reconciliation_required)),
          createdAt: row.createdAt,
        };
      }
      return {
        id: row.id,
        entryType: row.entryType,
        amount: row.amount,
        balanceBefore: row.balanceBefore,
        balanceAfter: row.balanceAfter,
        source: row.source,
        createdAt: row.createdAt,
      };
    });
    return {
      items,
      nextCursor: rows.length > PAGE_SIZE ? page.at(-1).id : null,
    };
  };
}
