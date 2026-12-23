import { metricKeys, outcomeRate, rateFor, sumMatches } from "../reporting/metrics.js";
import { analyticsGateways } from "./gatewayScope.js";
import { validRewards } from "./rewardsModel.js";
export const tabs = ["overview", "transactions", "growth", "settlements", "rewards"];
const legacy = { payments:"transactions", explore:"transactions", customers:"growth", financials:"settlements" };
export const analyticsView = value => tabs.includes(value) ? value : Object.hasOwn(legacy, value) ? legacy[value] : "overview";
const apiViews = [...tabs, ...Object.keys(legacy)];
const integer = n => Number.isSafeInteger(n) && n >= 0;
const amount = n => typeof n === "string" && /^\d+$/.test(n);
const rate = n => n === null || (Number.isFinite(n) && n >= 0 && n <= 100);
const fields = (obj, keys, check) => !!obj && keys.every(k => check(obj[k]));
const metric = m => fields(m, ["attempts","successful","failed","refunded","reversed","cancelled","unresolved","reconciliationRequired"], integer)
  && m.attempts === m.successful+m.failed+m.refunded+m.reversed+m.cancelled+m.unresolved
  && m.reconciliationRequired <= m.unresolved && amount(m.successfulPrincipalPaise) && m.successRate===outcomeRate(m);
const pair = p => metric(p?.current) && metric(p?.previous);
const list = (v, check) => Array.isArray(v) && v.every(check);
const named = v => typeof v?.name === "string";
const countRow = v => named(v) && integer(v.count);
const unique = rows => new Set(rows.map(r=>r.name)).size===rows.length;
const activitySums = data => ["current","previous"].every(period =>
  sumMatches(data.services.map(s=>s[period]),data.totals[period],metricKeys) &&
  sumMatches(data.trend.buckets.map(s=>s[period]),data.totals[period],metricKeys) &&
  (data.services.find(s=>s.name==="Add Money") ? sumMatches(data.gateways.map(s=>s[period]),data.services.find(s=>s.name==="Add Money")[period],metricKeys) : data.gateways.every(s=>s[period].attempts===0)));
const activityValid = data => pair(data.totals) && list(data.services, v => named(v) && pair(v)) && list(data.gateways, v => named(v) && pair(v))
  && ["hour","day"].includes(data.trend?.unit) && list(data.trend.buckets, pair)
  && data.heatmap?.length === 7 && list(data.heatmap, r => r.length === 24 && list(r, n => n === null || integer(n)))
  && list(data.insights, v => typeof v.title === "string" && typeof v.detail === "string")
  && unique(data.services) && unique(data.gateways) && activitySums(data);
const payKeys = ["attempts","successful","failed","reversed","unresolved","flagged"];
const paymentPartition = m => m.attempts===m.successful+m.failed+m.reversed+m.unresolved && m.flagged<=m.unresolved;
const paymentRate = m => rateFor(m.successful,m.successful+m.failed+m.reversed);
const paymentsValid = (data, tableOnly = false) => !!data && fields(data.totals, ["attempts","successful","failed","reversed","unresolved","flagged"], integer)
  && data.successRate===paymentRate(data.totals) && paymentPartition(data.totals) && (tableOnly && data.gatewayTableOnly===true ? data.funnel===undefined && data.failures===undefined : list(data.funnel, countRow) && list(data.failures, countRow))
  && list(data.gateways, g => named(g) && fields(g, ["attempts","successful","failed","reversed","unresolved","flagged","latencyCount"], integer)
    && g.successRate===paymentRate(g) && paymentPartition(g) && amount(g.successfulPrincipalPaise) && (g.medianSeconds === null || (Number.isFinite(g.medianSeconds)&&g.medianSeconds>=0)))
  && unique(data.gateways) && sumMatches(data.gateways,data.totals,payKeys);
const financialsValid = data => fields(data, ["postedPrincipalPaise","awaitingPrincipalPaise","aged24hPrincipalPaise"], amount)
  && fields(data, ["awaitingCount","reconciliationCount","unclassifiedCount"], integer)
  && list(data.buckets, v => countRow(v) && amount(v.amountPaise))
  && sumMatches(data.buckets,{count:data.awaitingCount,amountPaise:data.awaitingPrincipalPaise},["count","amountPaise"]);
const isoDate = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const growthValid = data => fields(data.funnel, ["registered","submitted","approved","firstPayment"], integer)
  && data.funnel.firstPayment <= data.funnel.approved && data.funnel.approved <= data.funnel.submitted && data.funnel.submitted <= data.funnel.registered
  && integer(data.previousRegistrations) && list(data.days, d => isoDate(d.date) && integer(d.current) && integer(d.previous))
  && data.days.reduce((n,d)=>n+d.current,0) === data.funnel.registered
  && data.days.reduce((n,d)=>n+d.previous,0) === data.previousRegistrations;
export function validateIntelligence(data, view, gateway = null) {
  const gatewayRows = rows => gateway ? list(rows, r => r.name === gateway) && rows.length === 1
    : Array.isArray(rows) && analyticsGateways.every(code => rows.some(r => r.name === code));
  const valid = data?.view === view && (data.gateway ?? null) === gateway && apiViews.includes(view) && data.window?.timezone === "Asia/Kolkata"
    && Number.isFinite(Date.parse(data.asOf)) && ["startDate","endDate"].every(k => isoDate(data.window[k]))
    && (view === "transactions" || view === "overview" ? activityValid(data) && paymentsValid(data.paymentDetails, view==="overview")
        && gatewayRows(data.gateways) && gatewayRows(data.paymentDetails.gateways)
        && data.gateways.length===data.paymentDetails.gateways.length
        && data.gateways.every(g=>{const p=data.paymentDetails.gateways.find(x=>x.name===g.name);return p && ["attempts","successful","failed","reversed","unresolved","successfulPrincipalPaise","successRate"].every(k=>p[k]===g.current[k]) && p.flagged===g.current.reconciliationRequired;})
        && (!gateway || (data.services.length === 1 && data.services[0].name === "Add Money"))
      : view === "explore" ? activityValid(data)
      : view === "payments" ? paymentsValid(data)
      : view === "growth" ? growthValid(data)
      : view === "customers" ? fields(data, ["transacting","firstTime","returning","multiService"], integer) && rate(data.returningShare)
        && list(data.cohorts, c => typeof c.date === "string" && integer(c.customers) && c.weeks?.length === 5 && list(c.weeks, v => v === null || (integer(v.count) && rate(v.rate) && typeof v.partial === "boolean")))
      : view === "rewards" ? validRewards(data)
      : financialsValid(data) && (view !== "settlements" || (list(data.daily, d => isoDate(d.date) && amount(d.amountPaise))
          && data.daily.reduce((n,d)=>n+BigInt(d.amountPaise),0n) === BigInt(data.postedPrincipalPaise))));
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
  return [["Group","Current transactions initiated","Previous transactions initiated","Current successful transaction amount (paise)","Previous successful transaction amount (paise)","Current payment success rate (%)","Previous payment success rate (%)"],
    ...rows.map(r => [r.name,r.current.attempts,r.previous.attempts,r.current.successfulPrincipalPaise,r.previous.successfulPrincipalPaise,r.current.successRate,r.previous.successRate])].map(r => r.map(quote).join(",")).join("\r\n");
}
