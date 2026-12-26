import { readRecentPayouts } from "./transactionHistory.js";

// Owner-scoped, read-only dashboard projection. Amounts remain decimal strings.
const IST = 330 * 60_000;
const DAY = 86_400_000;
const sqlDate = (ms) =>
  new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const dateKey = (ms) => new Date(ms).toISOString().slice(0, 10);
export function dashboardWindows(now = new Date()) {
  const local = new Date(now.getTime() + IST);
  const day = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
  );
  const month = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1);
  return {
    monthStart: sqlDate(month - IST),
    end: sqlDate(day + DAY - IST),
    trendStart: sqlDate(day - 6 * DAY - IST),
    days: Array.from({ length: 7 }, (_, i) => dateKey(day + (i - 6) * DAY)),
  };
}
function unsigned(value) {
  if (!/^\d+$/.test(String(value)))
    throw new Error("Invalid dashboard integer");
  return BigInt(value);
}
function decimalPaise(value) {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!m) throw new Error("Invalid dashboard money");
  return BigInt(m[1]) * 100n + BigInt((m[2] || "").padEnd(2, "0"));
}
const rupees = (paise) =>
  `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
export function decimalCoins(value) {
  if (!/^\d+(?:\.\d{1,6})?$/.test(String(value)))
    throw new Error("Invalid dashboard coins");
  return String(value);
}
export const coinsCreditedSql = (placeholders) => `CAST(COALESCE((SELECT SUM(c.coins) FROM coin_ledger_entries c
          LEFT JOIN payment_transactions p ON p.id=c.payment_id AND p.user_id=c.user_id
          LEFT JOIN bbps_orders b ON b.id=c.bbps_order_id AND b.user_id=c.user_id
          WHERE c.user_id=CAST(? AS UNSIGNED) AND c.entry_type='CREDIT'
            AND ((p.status='SUCCESS' AND p.gateway_code IN (${placeholders})) OR b.status='SUCCESS')),0) AS CHAR)`;

function recentPayin(row) {
  return {
    kind: "payin",
    id: String(row.transactionId),
    requestId: row.request_id,
    gateway: row.gateway,
    amount: rupees(decimalPaise(row.amount)),
    status: row.status,
    providerStatus: row.providerStatus,
    settlementType: row.settlementType,
    settlementStatus: row.settlementStatus,
    walletCredited: row.walletCredited,
    createdAt: row.createdAt,
  };
}
function recentPayout(row) {
  return {
    kind: "payout",
    source: row.source,
    id: row.id,
    requestId: row.requestId,
    amount: rupees(unsigned(row.amountPaise)),
    status: row.status,
    createdAt: row.createdAt,
  };
}
export function createCustomerDashboardReader({
  db,
  payinService,
  gatewayCodes,
  now = () => new Date(),
}) {
  if (!Array.isArray(gatewayCodes) || !gatewayCodes.length)
    throw new Error("Dashboard gateway catalogue missing");
  const placeholders = gatewayCodes.map(() => "?").join(",");
  return async function readDashboard({ userId, analyticsOnly = false }) {
    // Existing overview validates active customer ownership and reads main and
    // pending T+1 balances atomically. Never calculate balances from history.
    // PayTeam dashboard parallel reads: the repository invokes this only after
    // validating wallet ownership. No unauthenticated analytics queries.
    const w = dashboardWindows(now());
    const loadAdditional = () =>
      Promise.all([
        db.execute(
          `SELECT
        CAST((SELECT COUNT(*) FROM payment_transactions p WHERE p.user_id=CAST(? AS UNSIGNED) AND p.gateway_code IN (${placeholders}))
          + (SELECT COUNT(*) FROM payouts p WHERE p.user_id=CAST(? AS UNSIGNED))
          + (SELECT COUNT(*) FROM dmt_dev_unfunded_payouts p WHERE p.user_id=CAST(? AS UNSIGNED))
          + (SELECT COUNT(*) FROM bbps_orders b WHERE b.user_id=CAST(? AS UNSIGNED)) AS CHAR) AS transactionCount,
        CAST((SELECT COUNT(*) FROM payment_transactions p WHERE p.user_id=CAST(? AS UNSIGNED) AND p.gateway_code IN (${placeholders}) AND p.created_at>=? AND p.created_at<?)
          + (SELECT COUNT(*) FROM payouts p WHERE p.user_id=CAST(? AS UNSIGNED) AND p.created_at>=? AND p.created_at<?)
          + (SELECT COUNT(*) FROM dmt_dev_unfunded_payouts p WHERE p.user_id=CAST(? AS UNSIGNED) AND p.created_at>=? AND p.created_at<?)
          + (SELECT COUNT(*) FROM bbps_orders b WHERE b.user_id=CAST(? AS UNSIGNED) AND b.created_at>=? AND b.created_at<?) AS CHAR) AS monthTransactionCount,
        CAST(COALESCE((SELECT SUM(l.amount) FROM wallet_ledger_entries l
          JOIN payment_transactions p ON p.id=l.payment_id AND p.user_id=l.user_id
          WHERE l.user_id=CAST(? AS UNSIGNED) AND l.entry_type='CASHBACK' AND p.status='SUCCESS'
            AND p.gateway_code IN (${placeholders})),0) AS CHAR) AS cashback,
        ${coinsCreditedSql(placeholders)} AS coinsCredited`,
          [
            userId,
            ...gatewayCodes,
            userId,
            userId,
            userId,
            userId,
            ...gatewayCodes,
            w.monthStart, w.end,
            userId, w.monthStart, w.end,
            userId, w.monthStart, w.end,
            userId, w.monthStart, w.end,
            userId,
            ...gatewayCodes,
            userId,
            ...gatewayCodes,
          ],
        ),
        db.execute(
          `SELECT
        CAST(COALESCE(SUM(CASE WHEN l.payout_id IS NOT NULL AND p.status='SUCCESS' AND p.reconciliation_required=0
          AND r.state='CONSUMED' AND r.debit_entry_id=l.id THEN l.amount ELSE 0 END),0) AS CHAR) AS payoutSpend,
        CAST(COALESCE(SUM(CASE WHEN l.verification_attempt_id IS NOT NULL THEN l.amount ELSE 0 END),0) AS CHAR) AS verificationSpend,
        CAST(COALESCE(SUM(CASE WHEN b.status='SUCCESS' THEN l.amount ELSE 0 END),0) AS CHAR) AS bbpsSpend
        FROM wallet_ledger_entries l
        LEFT JOIN payouts p ON p.id=l.payout_id AND p.user_id=l.user_id
        LEFT JOIN payout_reservations r ON r.payout_id=p.id AND r.user_id=l.user_id
        LEFT JOIN bbps_orders b ON b.id=l.bbps_order_id AND b.user_id=l.user_id
        WHERE l.user_id=CAST(? AS UNSIGNED) AND l.entry_type='DEBIT' AND l.created_at>=? AND l.created_at<?`,
          [userId, w.monthStart, w.end],
        ),
        db.execute(
          `SELECT DATE_FORMAT(DATE_ADD(created_at,INTERVAL 330 MINUTE),'%Y-%m-%d') AS day_key,
        CAST(SUM(amountPaise) AS CHAR) AS amountPaise FROM (
          SELECT created_at,payable_amount_paise AS amountPaise FROM payment_transactions
          WHERE user_id=CAST(? AS UNSIGNED) AND gateway_code IN (${placeholders}) AND status='SUCCESS'
            AND reconciliation_required=0 AND created_at>=? AND created_at<?
          UNION ALL
          SELECT created_at,amount_paise AS amountPaise FROM payouts
          WHERE user_id=CAST(? AS UNSIGNED) AND status='SUCCESS' AND reconciliation_required=0 AND created_at>=? AND created_at<?
          UNION ALL
          SELECT created_at,payable_paise AS amountPaise FROM bbps_orders
          WHERE user_id=CAST(? AS UNSIGNED) AND status='SUCCESS' AND created_at>=? AND created_at<?
        ) AS activity GROUP BY day_key ORDER BY day_key`,
          [
            userId,
            ...gatewayCodes,
            w.trendStart,
            w.end,
            userId,
            w.trendStart,
            w.end,
            userId,
            w.trendStart,
            w.end,
          ],
        ),
        readRecentPayouts(db, userId),
        db.execute(
          `SELECT CAST(id AS CHAR) AS id, request_id AS requestId,
            CAST(bill_paise AS CHAR) AS amountPaise, status,
            created_at AS createdAt FROM bbps_orders
            WHERE user_id=CAST(? AS UNSIGNED) ORDER BY created_at DESC,id DESC LIMIT 5`,
          [userId],
        ),
      ]);
    const overview = await payinService.overview({
      userId, loadAdditional, ...(analyticsOnly ? { analyticsOnly } : {}),
    });
    const [statsResult, spendingResult, trendResult, payouts, bbpsResult] =
      overview.additional;
    const [[stats]] = statsResult;
    const [[spending]] = spendingResult;
    const [daily] = trendResult;
    const payoutSpend = decimalPaise(spending.payoutSpend);
    const verificationSpend = decimalPaise(spending.verificationSpend);
    const bbpsSpend = decimalPaise(spending.bbpsSpend);
    const [bbpsOrders] = bbpsResult;
    const trend = new Map(
      daily.map((row) => [row.day_key, unsigned(row.amountPaise)]),
    );
    const transactions = [
      ...overview.transactions.map(recentPayin),
      ...payouts.map(recentPayout),
      ...bbpsOrders.map((row) => ({
        kind: "bbps",
        id: row.id,
        requestId: row.requestId,
        amount: rupees(unsigned(row.amountPaise)),
        status: row.status,
        createdAt: row.createdAt,
      })),
    ]
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )
      .slice(0, 5);
    return {
      ...(!analyticsOnly ? {
        balance: overview.balance,
        settlementBalance: overview.settlementBalance,
      } : {}),
      transactionCount: unsigned(stats.transactionCount).toString(),
      monthTransactionCount: unsigned(stats.monthTransactionCount).toString(),
      monthSpent: rupees(payoutSpend + verificationSpend + bbpsSpend),
      savings: rupees(decimalPaise(stats.cashback)),
      coinsCredited: decimalCoins(stats.coinsCredited),
      categories: [
        rupees(payoutSpend),
        rupees(verificationSpend),
        rupees(bbpsSpend),
      ],
      trend: w.days.map((day) => ({
        day,
        amount: rupees(trend.get(day) ?? 0n),
      })),
      transactions,
    };
  };
}
