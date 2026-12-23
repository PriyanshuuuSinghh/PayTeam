import { transactionCohort, payinCohort, utcEpoch } from "./cohort.js";
import { ANALYTICS_GATEWAYS } from "./gatewayScope.js";
import { DAY, HOUR, OFFSET, sqlTime } from "./window.js";
import { addMetric, emptyMetric, compareMetric } from "./metrics.js";

const SERVICES = ["Add Money", "BBPS", "DMT Payouts"];
const INITIATION = utcEpoch("initiated");
const periodWhere = column => `((${column} >= ? AND ${column} < ?) OR (${column} >= ? AND ${column} < ?))`;
const pair = () => ({ current: emptyMetric(), previous: emptyMetric() });

export function summarizeActivity(rows, w) {
  const totals = pair();
  const services = new Map((w.gateway ? ["Add Money"] : SERVICES).map(service => [service, pair()]));
  const gateways = new Map((w.gateway ? [w.gateway] : ANALYTICS_GATEWAYS).map(name => [name, pair()]));
  const hourly = w.end - w.start === DAY;
  const size = hourly ? HOUR : DAY;
  const buckets = Array.from({ length: Math.ceil((w.cutoff - w.start) / size) },
    (_, idx) => ({ index: idx, ...pair() }));
  const heat = Array.from({ length: 7 }, () => Array(24).fill(null));
  // Null means the selected range has no observation for that weekday/hour.
  for (let epoch = w.start; epoch < w.cutoff; epoch += HOUR) {
    const ist = new Date((epoch + OFFSET) * 1000);
    heat[(ist.getUTCDay() + 6) % 7][ist.getUTCHours()] = 0;
  }
  for (const row of rows) {
    if (w.gateway && (row.gateway !== w.gateway || row.service !== "Add Money")) throw new Error("Unexpected gateway scope");
    const epoch = Number(row.hour_index) * HOUR - OFFSET;
    const period = epoch >= w.start ? "current" : "previous";
    const offset = epoch - (period === "current" ? w.start : w.previousStart);
    const index = Math.floor(offset / size);
    addMetric(totals[period], row);
    const service = services.get(row.service);
    if (!service) throw new Error("Unexpected service");
    addMetric(service[period], row);
    if (row.gateway != null) {
      if (!gateways.has(row.gateway)) gateways.set(row.gateway, pair());
      addMetric(gateways.get(row.gateway)[period], row);
    }
    if (buckets[index]) addMetric(buckets[index][period], row);
    if (period === "current") {
      const ist = new Date((epoch + OFFSET) * 1000);
      const d = (ist.getUTCDay() + 6) % 7, h = ist.getUTCHours();
      heat[d][h] = (heat[d][h] ?? 0) + Number(row.attempts);
    }
  }
  const serviceRows = [...services].map(([name, metrics]) => ({ name, ...metrics, ...compareMetric(metrics.current, metrics.previous) }));
  const insights = [];
  for (const service of serviceRows) {
    const { current, previous, principalChangePercent } = service;
    if (previous.successful >= 10 && current.successful >= 10 && principalChangePercent !== null && Math.abs(principalChangePercent) >= 15)
      insights.push({ type: principalChangePercent > 0 ? "positive" : "watch", title: `${service.name} transaction amount ${principalChangePercent > 0 ? "increased" : "decreased"}`,
        detail: `${Math.abs(principalChangePercent).toFixed(1)}% versus the previous comparable period.` });
    if (current.reconciliationRequired)
      insights.push({ type: "watch", title: `${service.name} requires review`, detail: `${current.reconciliationRequired} transactions flagged for reconciliation in the selected period.` });
  }
  const gatewayRows = [...gateways].map(([name, metrics]) => ({
    name, ...metrics, ...compareMetric(metrics.current, metrics.previous),
  }));
  for (const gateway of gatewayRows) {
    const resolved = m => m.successful + m.failed + m.reversed + m.refunded;
    if (resolved(gateway.current) >= 20 && resolved(gateway.previous) >= 20 &&
        gateway.successRateChangePoints <= -5 && gateway.successRateChangePoints !== null) {
      insights.push({ type: "watch", title: gateway.name + " success rate declined",
        detail: Math.abs(gateway.successRateChangePoints).toFixed(1) + " percentage points below the previous comparable period (at least 20 resolved transactions in each)." });
    }
  }
  if (totals.current.attempts >= 20) {
    const peak = Array.from({ length: 24 }, (_, hour) => heat.reduce((n, day) => n + (day[hour] ?? 0), 0));
    const hour = peak.indexOf(Math.max(...peak));
    insights.push({ type: "neutral", title: "Busiest IST hour",
      detail: String(hour).padStart(2, "0") + ":00–" + String((hour + 1) % 24).padStart(2, "0") + ":00 · " + peak[hour] + " transactions across the selected dates." });
  }
  if (!insights.length) insights.push({ type: "neutral", title: "No rule-based signals", detail: "Growth alerts require at least 10 successful attempts in each period; reconciliation alerts appear when flagged." });
  return { totals, services: serviceRows, gateways: gatewayRows,
    trend: { unit: hourly ? "hour" : "day", buckets }, heatmap: heat, insights };
}
export async function readActivity(db, w) {
  const period = [w.start, w.cutoff, w.previousStart, w.previousCutoff].map(sqlTime);
  const cohort = w.gateway
    ? payinCohort(column => periodWhere(column) + " AND p.gateway_code = ?")
    : transactionCohort(periodWhere);
  const params = w.gateway ? [...period, w.gateway] : [...period, ...period, ...period];
  const [rows] = await db.execute(`WITH cohort AS (${cohort})
    SELECT service, gateway, outcome, FLOOR((${INITIATION} + 19800) / 3600) AS hour_index,
      COUNT(*) AS attempts, SUM(flagged) AS flagged,
      CAST(COALESCE(SUM(CASE WHEN outcome = 'successful' THEN principal ELSE 0 END),0) AS CHAR) AS principal
    FROM cohort GROUP BY service, gateway, outcome, hour_index`,
    params);
  return summarizeActivity(rows, w);
}
