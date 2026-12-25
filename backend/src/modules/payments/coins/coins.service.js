import ApiError from "../../../utils/ApiError.js";
import { validateIdempotencyKey } from "../paymentIdempotency.js";
import { formatPaise } from "../money.js";
import { withReportingSnapshot } from "../../admin/reporting/readSnapshot.js";

const SOURCES = Object.freeze({
  PAYIN: { table: "payment_transactions", column: "payment_id" },
  BBPS: { table: "bbps_orders", column: "bbps_order_id" },
});
const MAX_ID = 18446744073709551615n;
const invalid = (message) => new ApiError(400, message, [], "COINS_INPUT_INVALID");
const notFound = () => new ApiError(404, "Transaction not found", [], "COINS_SOURCE_NOT_FOUND");
const notCredited = () => new ApiError(409, "Coins have not been credited or were reversed", [], "COINS_NOT_CREDITED");
const keyReused = () => new ApiError(409, "Idempotency-Key was already used with a different request", [], "IDEMPOTENCY_KEY_REUSED");

function validId(value) {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= MAX_ID;
}

function sourceDefinition(sourceType) {
  if (!Object.hasOwn(SOURCES, sourceType)) throw invalid("Choose PAYIN or BBPS");
  return SOURCES[sourceType];
}

export function validateCoinClaim(body, key) {
  validateIdempotencyKey(key);
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== 2 ||
      typeof body.sourceType !== "string" ||
      typeof body.requestId !== "string" ||
      !/^[A-Za-z0-9._:-]{8,64}$/.test(body.requestId)) {
    throw invalid("Provide sourceType and requestId");
  }
  sourceDefinition(body.sourceType);
  return { sourceType: body.sourceType, requestId: body.requestId, key };
}

export function validateCoinHistory(query = {}) {
  if (Object.keys(query).some((key) => !["before", "pageSize"].includes(key)) ||
      (query.before !== undefined && !validId(query.before)) ||
      (query.pageSize !== undefined &&
        (typeof query.pageSize !== "string" || !/^[1-9]\d{0,2}$/.test(query.pageSize) ||
          Number(query.pageSize) > 100))) {
    throw invalid("Provide a valid before cursor and pageSize between 1 and 100");
  }
  return { before: query.before ?? null, pageSize: Number(query.pageSize ?? 20) };
}

// These SQL fragments use fixed, internal table names, never request input.
export function coinsReceiptFields(sourceType) {
  const { table, column } = sourceDefinition(sourceType);
  const credit = "c." + column + "=" + table + ".id AND c.user_id=" + table + ".user_id AND c.entry_type='CREDIT'";
  const reversal = "r." + column + "=" + table + ".id AND r.user_id=" + table + ".user_id AND r.entry_type='REVERSAL'";
  return "EXISTS(SELECT 1 FROM coin_ledger_entries c JOIN coin_claim_acknowledgements a ON a.ledger_entry_id=c.id AND a.user_id=c.user_id WHERE " + credit + ") AS coins_claimed, " +
    "(" + table + ".status='SUCCESS' AND EXISTS(SELECT 1 FROM coin_ledger_entries c WHERE " + credit +
    " AND NOT EXISTS(SELECT 1 FROM coin_claim_acknowledgements a WHERE a.ledger_entry_id=c.id AND a.user_id=c.user_id)) AND NOT EXISTS(SELECT 1 FROM coin_ledger_entries r WHERE " + reversal + ")) AS coins_claimable";
}

export function coinsReceiptFlags(row) {
  return {
    coinsClaimed: Number(row.coins_claimed) === 1,
    coinsClaimable: Number(row.coins_claimable) === 1,
  };
}

// All current writers issue positive CREDIT entries. REVERSAL negates a credit.
// ADJUSTMENT has no documented direction or producer; do not silently count it.
const delta = "CASE WHEN entry_type='CREDIT' THEN coins WHEN entry_type='REVERSAL' THEN -coins END";
async function readBalance(conn, userId) {
  const [[row]] = await conn.execute(
    "SELECT CAST(COALESCE(SUM(" + delta + "),0) AS CHAR) AS balance, " +
    "COUNT(CASE WHEN entry_type='ADJUSTMENT' THEN 1 END) AS unsupported " +
    "FROM coin_ledger_entries WHERE user_id=CAST(? AS UNSIGNED)",
    [userId],
  );
  if (Number(row.unsupported) !== 0)
    throw new ApiError(503, "Coin balance requires an adjustment policy review", [], "COINS_REVIEW_REQUIRED");
  return row.balance;
}

export function createCoinsService(db) {
  async function claim(userId, body, idempotencyKey) {
    if (!validId(userId)) throw invalid("Invalid customer");
    const { sourceType, requestId, key } = validateCoinClaim(body, idempotencyKey);
    const { table, column } = sourceDefinition(sourceType);
    const conn = await db.getConnection();
    let reusable = true;
    try {
      await conn.beginTransaction();
      // The same source order lock serializes concurrent acknowledgements
      // and coordinates with the existing financial settlement transaction.
      const [[source]] = await conn.execute(
        "SELECT CAST(id AS CHAR) AS id, status FROM " + table +
        " WHERE user_id=CAST(? AS UNSIGNED) AND request_id=? FOR UPDATE",
        [userId, requestId],
      );
      if (!source) throw notFound();
      if (source.status !== "SUCCESS")
        throw invalid("Only successful transactions can be acknowledged");
      const [entries] = await conn.execute(
        "SELECT CAST(id AS CHAR) AS id, CAST(coins AS CHAR) AS coins, entry_type " +
        "FROM coin_ledger_entries WHERE user_id=CAST(? AS UNSIGNED) AND " + column +
        "=? AND entry_type IN ('CREDIT','REVERSAL') FOR SHARE",
        [userId, source.id],
      );
      const credit = entries.find((entry) => entry.entry_type === "CREDIT");
      if (!credit || entries.some((entry) => entry.entry_type === "REVERSAL")) throw notCredited();

      // Only the acknowledgement table is written. This endpoint NEVER
      // inserts a coin ledger credit, debits a wallet or contacts a provider.
      let alreadyClaimed = false;
      try {
        await conn.execute(
          "INSERT INTO coin_claim_acknowledgements (ledger_entry_id,user_id,idempotency_key) VALUES (?,?,?)",
          [credit.id, userId, key],
        );
      } catch (error) {
        if (error.code !== "ER_DUP_ENTRY") throw error;
        alreadyClaimed = true;
      }
      const [claims] = await conn.execute(
        "SELECT CAST(ledger_entry_id AS CHAR) AS ledgerId, idempotency_key AS claimKey, claimed_at AS claimedAt " +
        "FROM coin_claim_acknowledgements WHERE user_id=CAST(? AS UNSIGNED) " +
        "AND (ledger_entry_id=? OR idempotency_key=?) FOR UPDATE",
        [userId, credit.id, key],
      );
      if (claims.some((entry) => entry.claimKey === key && entry.ledgerId !== credit.id))
        throw keyReused();
      const acknowledgement = claims.find((entry) => entry.ledgerId === credit.id);
      if (!acknowledgement) throw new ApiError(503, "Coin acknowledgement unavailable", [], "COINS_REVIEW_REQUIRED");
      const totalCoinsBalance = await readBalance(conn, userId);
      await conn.commit();
      return {
        claimed: true, alreadyClaimed, coinsEarned: credit.coins,
        totalCoinsBalance, ledgerEntryId: "coin_" + credit.id,
        claimedAt: acknowledgement.claimedAt,
      };
    } catch (error) {
      try { await conn.rollback(); } catch { reusable = false; conn.destroy(); }
      throw error;
    } finally {
      if (reusable) conn.release();
    }
  }

  async function history(userId, query = {}) {
    if (!validId(userId)) throw invalid("Invalid customer");
    const { before, pageSize } = validateCoinHistory(query);
    return withReportingSnapshot(db, async (conn) => {
      const totalCoinsBalance = await readBalance(conn, userId);
      const [rows] = await conn.execute(
        "SELECT CAST(l.id AS CHAR) AS id, l.entry_type AS entryType, " +
        "CASE WHEN l.payment_id IS NOT NULL THEN 'PAYIN' ELSE 'BBPS' END AS sourceType, " +
        "COALESCE(p.request_id,b.request_id) AS requestId, " +
        "CAST(COALESCE(p.requested_amount_paise,b.bill_paise) AS CHAR) AS amountPaise, " +
        "CAST(l.coins AS CHAR) AS coins, CAST(l.balance_after AS CHAR) AS balanceAfter, " +
        "l.created_at AS createdAt, a.claimed_at AS claimedAt, " +
        "EXISTS(SELECT 1 FROM coin_ledger_entries r WHERE r.user_id=l.user_id AND r.entry_type='REVERSAL' " +
        "AND (r.payment_id=l.payment_id OR r.bbps_order_id=l.bbps_order_id)) AS reversed " +
        "FROM (SELECT c.*, SUM(" + delta + ") OVER (ORDER BY id ROWS UNBOUNDED PRECEDING) AS balance_after " +
        "FROM coin_ledger_entries c WHERE c.user_id=CAST(? AS UNSIGNED)) l " +
        "LEFT JOIN payment_transactions p ON p.id=l.payment_id AND p.user_id=l.user_id " +
        "LEFT JOIN bbps_orders b ON b.id=l.bbps_order_id AND b.user_id=l.user_id " +
        "LEFT JOIN coin_claim_acknowledgements a ON a.ledger_entry_id=l.id AND a.user_id=l.user_id " +
        "WHERE (? IS NULL OR l.id<CAST(? AS UNSIGNED)) ORDER BY l.id DESC LIMIT ?",
        [userId, before, before, pageSize + 1],
      );
      const items = rows.slice(0, pageSize).map((row) => {
        if (!row.requestId || row.amountPaise == null)
          throw new ApiError(503, "Coin ledger source requires review", [], "COINS_REVIEW_REQUIRED");
        return {
          id: "coin_" + row.id,
          entryType: row.entryType === "REVERSAL" ? "DEBIT" : "CREDIT",
          sourceType: row.sourceType,
          requestId: row.requestId,
          title: row.sourceType === "PAYIN" ? "Add Money Reward" : "BBPS Reward",
          amount: formatPaise(row.amountPaise),
          coins: row.coins,
          balanceAfter: row.balanceAfter,
          status: row.entryType === "REVERSAL" || Number(row.reversed) === 1 ? "REVERSED" : row.claimedAt ? "CLAIMED" : "CREDITED",
          createdAt: row.createdAt,
          claimedAt: row.claimedAt ?? null,
        };
      });
      return {
        totalCoinsBalance,
        // Claims never hold earned Coins pending. Unsettled transactions are
        // not ledger credits and must not be included in this balance.
        pendingCoins: "0.000000",
        items,
        nextCursor: rows.length > pageSize ? rows[pageSize - 1].id : null,
      };
    });
  }
  return Object.freeze({ claim, history });
}
