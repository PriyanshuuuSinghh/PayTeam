import { validRewards } from "./rewardsModel.js";
export const tabs = ["overview", "payments", "customers", "financials", "explore", "rewards"];
const integer = n => Number.isSafeInteger(n) && n >= 0;
const amount = n => typeof n === "string" && /^\d+$/.test(n);
const rate = n => n === null || (Number.isFinite(n) && n >= 0 && n <= 100);
const fields = (obj, keys, check) => !!obj && keys.every(k => check(obj[k]));
const metric = m => fields(m, ["attempts","successful","failed","refunded","reversed","cancelled","unresolved","reconciliationRequired"], integer)
  && m.attempts === m.successful+m.failed+m.refunded+m.reversed+m.cancelled+m.unresolved
  && m.reconciliationRequired <= m.unresolved && amount(m.successfulPrincipalPaise) && rate(m.successRate);
const pair = p => metric(p?.current) && metric(p?.previous);
const list = (v, check) => Array.isArray(v) && v.every(check);
const named = v => typeof v?.name === "string";
const countRow = v => named(v) && integer(v.count);
export function validateIntelligence(data, view) {
  const valid = data?.view === view && tabs.includes(view) && data.window?.timezone === "Asia/Kolkata"
    && Number.isFinite(Date.parse(data.asOf)) && ["startDate","endDate"].every(k => /^\d{4}-\d{2}-\d{2}$/.test(data.window[k]))
    && (view === "overview" || view === "explore"
      ? pair(data.totals) && list(data.services, v => named(v) && pair(v)) && list(data.gateways, v => named(v) && pair(v))
        && ["hour","day"].includes(data.trend?.unit) && list(data.trend.buckets, pair)
        && data.heatmap?.length === 7 && list(data.heatmap, r => r.length === 24 && list(r, n => n === null || integer(n)))
        && list(data.insights, v => typeof v.title === "string" && typeof v.detail === "string")
      : view === "payments"
        ? fields(data.totals, ["attempts","successful","failed","reversed","unresolved","flagged"], integer)
          && rate(data.successRate) && list(data.funnel, countRow) && list(data.failures, countRow)
          && list(data.gateways, g => named(g) && fields(g, ["attempts","successful","failed","reversed","unresolved","flagged","latencyCount"], integer)
            && rate(g.successRate) && amount(g.successfulPrincipalPaise) && (g.medianSeconds === null || Number.isFinite(g.medianSeconds)))
        : view === "customers"
          ? fields(data, ["transacting","firstTime","returning","multiService"], integer) && rate(data.returningShare)
            && list(data.cohorts, c => typeof c.date === "string" && integer(c.customers) && c.weeks?.length === 5 && list(c.weeks, v => v === null || (integer(v.count) && rate(v.rate) && typeof v.partial === "boolean")))
          : view === "rewards" ? validRewards(data)
          : fields(data, ["postedPrincipalPaise","awaitingPrincipalPaise","aged24hPrincipalPaise"], amount)
            && fields(data, ["awaitingCount","reconciliationCount","unclassifiedCount"], integer)
            && list(data.buckets, v => countRow(v) && amount(v.amountPaise)));
  if (!valid) throw new Error("Invalid analytics intelligence response");
  return data;
}
export function simulateFee(volumePaise, chargeBps, costBps) {
  if (!amount(volumePaise) || !integer(chargeBps) || !integer(costBps) || chargeBps > 10000 || costBps > 10000) return null;
  const volume = BigInt(volumePaise);
  const fee = bps => (volume * BigInt(bps) + 5000n) / 10000n;
  return { charge: fee(chargeBps), cost: fee(costBps), difference: fee(chargeBps) - fee(costBps) };
}
export function percentOf(value, maximum) {
  const max = BigInt(maximum);
  return max > 0n ? Number(BigInt(value)*10000n/max)/100 : 0;
}
export function compareCsv(rows) {
  const quote = v => '"' + String(v ?? "").replace(/^[\s]*[=+\-@\t\r]/, m => "'" + m).replace(/"/g, '""') + '"';
  return [["Group","Current attempts","Previous attempts","Current successful principal (paise)","Previous successful principal (paise)","Current resolved success rate (%)","Previous resolved success rate (%)"],
    ...rows.map(r => [r.name,r.current.attempts,r.previous.attempts,r.current.successfulPrincipalPaise,r.previous.successfulPrincipalPaise,r.current.successRate,r.previous.successRate])].map(r => r.map(quote).join(",")).join("\r\n");
}
