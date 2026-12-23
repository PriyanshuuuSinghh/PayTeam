import { bounds, addMoneyEvidence, unresolvedPayin } from "./cohort.js";
import { sqlTime } from "./window.js";
import { count, ratio, paise } from "./metrics.js";

import { ANALYTICS_GATEWAYS } from "./gatewayScope.js";
const allCounters = ["attempts", "successful", "failed", "reversed", "unresolved", "flagged",
  "ordered", "verified", "credited", "initiationRejected", "providerFailed", "otherFailed", "latencyCount"];

export function summarizePayments(rows, gateway = null, tableOnly = false) {
  const counters = tableOnly ? allCounters.filter(k=>!["ordered","verified","credited","initiationRejected","providerFailed","otherFailed"].includes(k)) : allCounters;
  const gateways = new Map((gateway ? [gateway] : ANALYTICS_GATEWAYS).map(name => [name, { name, ...Object.fromEntries(counters.map(k => [k, 0])), successRate: null, medianSeconds: null, successfulPrincipalPaise: "0" }]));
  const sums = Object.fromEntries(counters.map(k => [k, 0]));
  for (const row of rows) {
    if (gateway && row.gateway !== gateway) throw new Error("Unexpected gateway scope");
    const values = Object.fromEntries(counters.map(k => [k, count(row[k])]));
    if (values.attempts !== values.successful + values.failed + values.reversed + values.unresolved ||
        values.flagged > values.unresolved || (!tableOnly && (values.credited > values.verified ||
        values.verified > values.ordered || values.ordered > values.attempts ||
        values.failed !== values.initiationRejected + values.providerFailed + values.otherFailed)))
      throw new Error("Inconsistent payment analytics counts");
    for (const key of counters) sums[key] += values[key];
    gateways.set(row.gateway, { name: row.gateway, ...values, successRate: ratio(values.successful, values.successful + values.failed + values.reversed),
      medianSeconds: row.medianSeconds === null || row.medianSeconds === undefined ? null : Number(row.medianSeconds),
      successfulPrincipalPaise: paise(row.principal).toString() });
  }
  return {
    totals: sums,
    successRate: ratio(sums.successful, sums.successful + sums.failed + sums.reversed),
    ...(tableOnly ? { gatewayTableOnly: true } : { funnel: [
      { name: "Initiated", count: sums.attempts },
      { name: "Provider order recorded", count: sums.ordered },
      { name: "Success event verified", count: sums.verified },
      { name: "Wallet credit recorded", count: sums.credited },
    ],
    failures: [
      { name: "Initiation rejected", count: sums.initiationRejected },
      { name: "Provider payment failed", count: sums.providerFailed },
      { name: "Other / unavailable reason", count: sums.otherFailed },
    ],
    }),
    gateways: [...gateways.values()],
  };
}

export async function readPayments(db, w) {
  // Funnel stages are nested, historical evidence (not inferred from current status).
  // Delayed settlement is not a failure. Do not expose raw provider payloads/reasons.
  const [rows] = await db.execute(`WITH evidence AS (
    SELECT p.gateway_code AS gateway, p.status, p.reconciliation_required AS flagged,
      p.wallet_credit_paise AS principal,
      ${w.gatewayTableOnly ? "" : `p.failure_reason,
      (p.provider_order_id IS NOT NULL AND p.provider_order_id <> '') AS ordered,
      EXISTS (SELECT 1 FROM payment_state_events e WHERE e.payment_id = p.id AND e.new_state = 'SUCCESS') AS verified,
      EXISTS (SELECT 1 FROM wallet_ledger_entries l
        WHERE l.payment_id = p.id AND l.user_id = p.user_id AND l.wallet_balance_type = 'MAIN'
          AND l.entry_type = 'CREDIT' AND l.reason = 'ADD_MONEY_SETTLEMENT'
          AND l.amount * 100 = p.wallet_credit_paise) AS credited,`}
      CASE WHEN p.reconciliation_required = 0 AND p.status IN ('SUCCESS','FAILED','REVERSED')
        THEN TIMESTAMPDIFF(MICROSECOND, p.initiated_at,
          CASE WHEN p.status = 'REVERSED' THEN p.reversed_at ELSE p.completed_at END) / 1000000 END AS seconds
    FROM payment_transactions p WHERE ${bounds("p.initiated_at")} AND ${addMoneyEvidence}${w.gateway ? " AND p.gateway_code = ?" : ""}
  ), ranked AS (
    SELECT gateway, seconds, ROW_NUMBER() OVER (PARTITION BY gateway ORDER BY seconds) AS rn,
      COUNT(*) OVER (PARTITION BY gateway) AS n FROM evidence WHERE seconds >= 0
  ), latencies AS (
    SELECT gateway, MAX(n) AS latencyCount, AVG(CASE WHEN rn IN (FLOOR((n+1)/2), FLOOR((n+2)/2)) THEN seconds END) AS medianSeconds
    FROM ranked GROUP BY gateway
  ), totals AS (
    SELECT gateway, COUNT(*) AS attempts,
      SUM(status='SUCCESS' AND flagged=0) AS successful,
      SUM(status='FAILED' AND flagged=0) AS failed,
      SUM(status='REVERSED' AND flagged=0) AS reversed,
      SUM(${unresolvedPayin("status", "flagged")}) AS unresolved,
      SUM(flagged) AS flagged,
      ${w.gatewayTableOnly ? "" : `SUM(ordered) AS ordered, SUM(ordered AND verified) AS verified,
      SUM(ordered AND verified AND credited) AS credited,
      SUM(status='FAILED' AND flagged=0 AND failure_reason='PG5_INITIATION_REJECTED') AS initiationRejected,
      SUM(status='FAILED' AND flagged=0 AND failure_reason='PG5_PAYMENT_FAILED') AS providerFailed,
      SUM(status='FAILED' AND flagged=0 AND COALESCE(failure_reason,'') NOT IN ('PG5_INITIATION_REJECTED','PG5_PAYMENT_FAILED')) AS otherFailed,`}
      CAST(COALESCE(SUM(CASE WHEN status='SUCCESS' AND flagged=0 THEN principal ELSE 0 END),0) AS CHAR) AS principal
    FROM evidence GROUP BY gateway
  ) SELECT totals.*, latencies.medianSeconds, COALESCE(latencies.latencyCount,0) AS latencyCount
      FROM totals LEFT JOIN latencies ON totals.gateway=latencies.gateway`,
    [sqlTime(w.start), sqlTime(w.cutoff), ...(w.gateway ? [w.gateway] : [])]);
  return summarizePayments(rows, w.gateway, w.gatewayTableOnly);
}
