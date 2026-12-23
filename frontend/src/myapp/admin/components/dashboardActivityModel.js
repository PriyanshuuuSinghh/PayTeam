import { outcomeRate, sumMatches } from "./reporting/metrics.js";
import { isRewardSummary } from "./analytics/rewardsModel.js";
import { analyticsRangeError } from "./analyticsDateRange.js";

const count=n=>Number.isSafeInteger(n)&&n>=0;
const money=n=>typeof n==="string"&&/^\d+$/.test(n);
const fields=(v,keys,fn)=>!!v&&keys.every(k=>fn(v[k]));
const names=["Add Money","BBPS","DMT Payouts"];
const keys=["attempts","successful","failed","refunded","reversed","cancelled","unresolved","reconciliationRequired"];
function metric(m) {
  return fields(m,keys,count)&&m.total===m.attempts&&m.attempts===m.successful+m.failed+m.refunded+m.reversed+m.cancelled+m.unresolved&&m.reconciliationRequired<=m.unresolved&&money(m.successfulPrincipalPaise)&&money(m.volumePaise)&&m.successRate===outcomeRate(m);
}
export function validateDashboardActivity(data) {
  const t=data?.transactions,w=data?.window;
  if(w?.timezone!=="Asia/Kolkata"||!fields(w,["startDate","endDate"],v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v))||
    !fields(data.customers,["total","active"],count)||data.customers.active>data.customers.total||
    !fields(data.kyc,["pending","underReview"],count)||!metric(t)||t.currency!=="INR"||
    t.failedPayments!==t.failed+t.refunded||!money(t.previousPrincipalPaise)||!Array.isArray(t.services)||t.services.length!==3||
    !names.every(name=>t.services.some(s=>s.service===name&&metric(s)))||
    !sumMatches(t.services,t,[...keys,"successfulPrincipalPaise","volumePaise"])||
    !Array.isArray(data.trend)||!data.trend.every(d=>/^\d{4}-\d{2}-\d{2}$/.test(d.date)&&money(d.successfulPrincipalPaise)&&count(d.attempts)&&typeof d.partial==="boolean")||
    !sumMatches(data.trend.filter(d=>d.date>=w.startDate&&d.date<=w.endDate),t,["attempts","successfulPrincipalPaise"])||
    !isRewardSummary(data.rewards)) throw new Error("Invalid dashboard activity response");
  return {...data,transactions:{...t,services:names.map(name=>t.services.find(s=>s.service===name))}};
}
export function presetRange(preset,today,custom) {
  const shift=n=>new Date(Date.parse(today+"T00:00:00Z")-n*86400000).toISOString().slice(0,10);
  if(preset==="custom") return custom;
  if(preset==="yesterday") return {startDate:shift(1),endDate:shift(1)};
  return {startDate:shift(preset==="7"?6:preset==="30"?29:0),endDate:today};
}
export { analyticsRangeError };
