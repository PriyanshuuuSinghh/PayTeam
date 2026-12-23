import { DAY, OFFSET, sqlTime } from "./window.js";
import { count, ratio } from "./metrics.js";
import { addMoneyEvidence, payinOutcome, bbpsOutcome } from "./cohort.js";

// Gross transaction-linked issuance: actual immutable credits, not prospective
// coins_earned on an unposted quote. Add Money and BBPS are the persisted sources.
const credits = `SELECT c.user_id, c.created_at, c.coins,
  CASE WHEN p.id IS NOT NULL THEN 'Add Money' ELSE 'BBPS' END AS service,
  COALESCE(p.id,b.id) AS source_id,
  COALESCE(p.scheme_id,b.scheme_id) AS scheme_id
FROM coin_ledger_entries c
LEFT JOIN payment_transactions p ON p.id=c.payment_id AND p.user_id=c.user_id
LEFT JOIN bbps_orders b ON b.id=c.bbps_order_id AND b.user_id=c.user_id
WHERE c.entry_type='CREDIT' AND c.created_at>=? AND c.created_at<?
  AND ((p.id IS NOT NULL AND c.reason='ADD_MONEY_SETTLEMENT')
    OR (b.id IS NOT NULL AND c.reason='BBPS_SUCCESS'))`;
const aggregate = `CAST(COALESCE(SUM(coins),0) AS CHAR) AS coins,
  COUNT(DISTINCT user_id) AS customers, COUNT(DISTINCT service,source_id) AS transactions`;
const units = v => {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(String(v ?? "0"));
  if (!match) throw new Error("Invalid coin ledger amount");
  return BigInt(match[1]) * 1000000n + BigInt((match[2] ?? "").padEnd(6,"0"));
};
const decimal = n => `${n/1000000n}.${String(n%1000000n).padStart(6,"0")}`;
const metric = row => ({
  coins: decimal(units(row?.coins)),
  customers: count(row?.customers), transactions: count(row?.transactions),
});
export function summarizeRewards(rows, w) {
  const total = metric(rows.find(r => r.kind==="total"));
  const daily = new Map(rows.filter(r=>r.kind==="day").map(r=>[r.label,metric(r)]));
  const days = Array.from({length:Math.ceil((w.cutoff-w.start)/DAY)}, (_,i)=>{
    const date=new Date((w.start+i*DAY+OFFSET)*1000).toISOString().slice(0,10);
    return { date, ...(daily.get(date) ?? metric()) };
  });
  const labelled = kind => rows.filter(r=>r.kind===kind).map(r=>({ name:String(r.label), ...metric(r) }))
    .sort((a,b)=>units(a.coins)===units(b.coins)?a.name.localeCompare(b.name):units(a.coins)>units(b.coins)?-1:1);
  const prior=metric(rows.find(r=>r.kind==="prior"));
  const eligible=rows.find(r=>r.kind==="penetration");
  const rewarded=rows.find(r=>r.kind==="repeat_rewarded");
  const unrewarded=rows.find(r=>r.kind==="repeat_unrewarded");
  const eligibleCount=count(eligible?.transactions), rewardedCount=count(eligible?.customers);
  const repeat=row=>({customers:count(row?.customers),repeat:count(row?.transactions),rate:ratio(count(row?.transactions),count(row?.customers))});
  return {
    ...total, previousCoins:prior.coins,
    penetration:{eligibleTransactions:eligibleCount,rewardedTransactions:rewardedCount,rate:ratio(rewardedCount,eligibleCount)},
    repeat:{rewarded:repeat(rewarded),unrewarded:repeat(unrewarded)},
    averageCoins: total.transactions ? decimal((units(total.coins)+BigInt(total.transactions)/2n)/BigInt(total.transactions)) : null,
    daily:days, services:labelled("service"), schemes:labelled("scheme"), topEarners:labelled("customer"),
  };
}
export async function readRewards(db,w,{summaryOnly=false}={}) {
  // Same initiation cohort for penetration and repeat engagement. Credit
  // posting cohorts remain separate: asynchronous settlement can cross days.
  const extraCtes = summaryOnly ? "" : `,
    prior_credits AS (${credits}),
    eligible AS (
      SELECT 'Add Money' AS service,p.id AS source_id,p.user_id,
        EXISTS(SELECT 1 FROM coin_ledger_entries c WHERE c.payment_id=p.id AND c.user_id=p.user_id
          AND c.entry_type='CREDIT' AND c.reason='ADD_MONEY_SETTLEMENT' AND c.created_at<?) AS rewarded
      FROM payment_transactions p WHERE p.initiated_at>=? AND p.initiated_at<?
        AND ${addMoneyEvidence} AND (${payinOutcome})='successful'
      UNION ALL
      SELECT 'BBPS',p.id,p.user_id,
        EXISTS(SELECT 1 FROM coin_ledger_entries c WHERE c.bbps_order_id=p.id AND c.user_id=p.user_id
          AND c.entry_type='CREDIT' AND c.reason='BBPS_SUCCESS' AND c.created_at<?)
      FROM bbps_orders p WHERE p.created_at>=? AND p.created_at<? AND (${bbpsOutcome})='successful'
    ),
    per_customer AS (
      SELECT user_id,COUNT(*) AS attempts,MAX(rewarded) AS rewarded FROM eligible GROUP BY user_id
    )`;
  const parts = summaryOnly ? "" : `
    UNION ALL SELECT 'prior','',${aggregate} FROM prior_credits
    UNION ALL SELECT 'penetration','','0',COUNT(CASE WHEN rewarded=1 THEN 1 END),COUNT(*) FROM eligible
    UNION ALL SELECT 'repeat_rewarded','','0',COUNT(*),COUNT(CASE WHEN attempts>=2 THEN 1 END) FROM per_customer WHERE rewarded=1
    UNION ALL SELECT 'repeat_unrewarded','','0',COUNT(*),COUNT(CASE WHEN attempts>=2 THEN 1 END) FROM per_customer WHERE rewarded=0
    UNION ALL SELECT 'day',DATE_FORMAT(DATE_ADD(created_at,INTERVAL 330 MINUTE),'%Y-%m-%d'),${aggregate}
      FROM credits GROUP BY DATE_FORMAT(DATE_ADD(created_at,INTERVAL 330 MINUTE),'%Y-%m-%d')
    UNION ALL SELECT 'service',service,${aggregate} FROM credits GROUP BY service
    UNION ALL SELECT 'scheme',CAST(scheme_id AS CHAR),coins,customers,transactions FROM (
      SELECT scheme_id,${aggregate} FROM credits GROUP BY scheme_id ORDER BY SUM(coins) DESC,scheme_id LIMIT 10
    ) top_schemes
    ${w.omitTopEarners ? "" : `UNION ALL SELECT 'customer',CAST(user_id AS CHAR),coins,customers,transactions FROM (
      SELECT user_id,${aggregate} FROM credits GROUP BY user_id ORDER BY SUM(coins) DESC,user_id LIMIT 10
    ) top_customers`}`;
  const params=[sqlTime(w.start),sqlTime(w.cutoff)];
  if(!summaryOnly) params.push(sqlTime(w.previousStart),sqlTime(w.previousCutoff),...Array.from({length:2},()=>[sqlTime(w.cutoff),sqlTime(w.start),sqlTime(w.cutoff)]).flat());
  const [rows]=await db.execute(`WITH credits AS (${credits})${extraCtes}
    SELECT 'total' AS kind,'' AS label,${aggregate} FROM credits${parts}`,params);
  if (!rows.some(r=>r.kind==="total")) throw new Error("Missing reward aggregate");
  if(summaryOnly) return metric(rows.find(r=>r.kind==="total"));
  return summarizeRewards(rows,w);
}
