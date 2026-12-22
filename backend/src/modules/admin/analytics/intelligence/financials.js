import { bounds, addMoneyEvidence } from "./cohort.js";
import { DAY, OFFSET, sqlTime } from "./window.js";
import { count, paise } from "./metrics.js";

const AGES = ["Under 6 hours", "6–24 hours", "24–48 hours", "Over 48 hours"];
export function summarizeFinancials(row = {}) {
  const buckets = AGES.map((name, index) => ({ name, count: count(row["n" + index]), amountPaise: paise(row["v" + index]).toString() }));
  return {
    postedPrincipalPaise: paise(row.posted).toString(),
    awaitingPrincipalPaise: buckets.reduce((sum, item) => sum + paise(item.amountPaise), 0n).toString(),
    awaitingCount: buckets.reduce((sum, item) => sum + item.count, 0),
    aged24hPrincipalPaise: (paise(row.v2) + paise(row.v3)).toString(),
    reconciliationCount: count(row.flagged),
    unclassifiedCount: count(row.unclassified),
    buckets,
    contributionAvailable: false,
  };
}

export async function readFinancials(db, w) {
  // Posted credits use ledger posting time. Backlog is live at read time, not the
  // selected historical range. Only explicit T+1 awaiting-release evidence is
  // classified; flagged or inconsistent SUCCESS rows are reported separately.
  const gatewayWhere = w.gateway ? " AND p.gateway_code = ?" : "";
  const gatewayParams = w.gateway ? [w.gateway] : [];
  const [rows] = await db.execute(`WITH posted AS (
    SELECT FLOOR((TIMESTAMPDIFF(SECOND,'1970-01-01 00:00:00',l.created_at)+19800)/86400) AS day_index,
      CAST(SUM(l.amount * 100) AS DECIMAL(65,0)) AS amount
      FROM wallet_ledger_entries l JOIN payment_transactions p
        ON p.id=l.payment_id AND p.user_id=l.user_id
      WHERE l.wallet_balance_type='MAIN' AND l.entry_type='CREDIT'
        AND l.reason='ADD_MONEY_SETTLEMENT' AND ${bounds("l.created_at")} AND ${addMoneyEvidence}${gatewayWhere}
      GROUP BY day_index
  ), posted_total AS (SELECT COALESCE(SUM(amount),0) AS amount FROM posted), uncredited AS (
    SELECT p.wallet_credit_paise AS principal, p.reconciliation_required AS flagged,
      TIMESTAMPDIFF(SECOND,p.completed_at,CAST(? AS DATETIME(3))) AS age,
      (JSON_UNQUOTE(JSON_EXTRACT(p.calculation_snapshot,'$.settlementType'))='T_PLUS_1'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response,'$.settlementStatus'))='AWAITING_RELEASE'
        AND JSON_UNQUOTE(JSON_EXTRACT(p.provider_response,'$.status'))='SUCCESS') AS awaiting
    FROM payment_transactions p WHERE p.status='SUCCESS' AND ${addMoneyEvidence}${gatewayWhere} AND NOT EXISTS (
      SELECT 1 FROM wallet_ledger_entries l WHERE l.payment_id=p.id AND l.user_id=p.user_id
        AND l.wallet_balance_type='MAIN' AND l.entry_type='CREDIT' AND l.reason='ADD_MONEY_SETTLEMENT'
        AND l.amount * 100 = p.wallet_credit_paise)
  ), classified AS (
    SELECT *, CASE WHEN flagged=0 AND awaiting=1 AND age>=0 AND principal>0
      THEN CASE WHEN age<21600 THEN 0 WHEN age<86400 THEN 1 WHEN age<172800 THEN 2 ELSE 3 END END AS bucket
    FROM uncredited
  ), ageing AS (
    SELECT COUNT(CASE WHEN flagged=1 THEN 1 END) AS flagged,
      COUNT(CASE WHEN flagged=0 AND bucket IS NULL THEN 1 END) AS unclassified,
      ${Array.from({ length: 4 }, (_, i) => `COUNT(CASE WHEN bucket=${i} THEN 1 END) AS n${i},
      CAST(COALESCE(SUM(CASE WHEN bucket=${i} THEN principal ELSE 0 END),0) AS CHAR) AS v${i}`).join(", ")}
    FROM classified
  ) SELECT CAST(total.amount AS CHAR) AS posted, ageing.*, daily.day_index, CAST(daily.amount AS CHAR) AS daily_amount FROM posted_total total CROSS JOIN ageing
      LEFT JOIN posted daily ON TRUE`,
    [sqlTime(w.start), sqlTime(w.cutoff), ...gatewayParams, sqlTime(w.now), ...gatewayParams]);
  const summary = summarizeFinancials(rows[0]);
  if (w.view !== "settlements") return summary;
  return { ...summary, daily: summarizeSettlementDays(rows, w) };
}

export function summarizeSettlementDays(rows, w) {
  const start = Math.floor((w.start + OFFSET) / DAY);
  const daily = Array.from({ length: Math.ceil((w.cutoff - w.start) / DAY) }, (_, i) => ({
    date: new Date((start + i) * DAY * 1000).toISOString().slice(0, 10), amountPaise: "0",
  }));
  for (const row of rows) {
    if (row.day_index == null) continue;
    const day = daily[Number(row.day_index) - start];
    if (!day) throw new Error("Unexpected settlement posting date");
    day.amountPaise = (paise(day.amountPaise) + paise(row.daily_amount)).toString();
  }
  if (daily.reduce((sum, day) => sum + paise(day.amountPaise), 0n) !== paise(rows[0]?.posted))
    throw new Error("Settlement daily amounts do not match total");
  return daily;
}
