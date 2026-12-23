import { rateFor } from "../reporting/metrics.js";
const isCount = n => Number.isSafeInteger(n) && n >= 0;
export const coinUnits = value => {
  const m=/^(\d+)\.(\d{6})$/.exec(value);
  if(!m) throw new Error("Invalid coin quantity");
  return BigInt(m[1])*1000000n+BigInt(m[2]);
};
export function formatCoins(value) { return formatCoinUnits(coinUnits(value)); }
export function formatCoinUnits(units) {
  const fraction=String(units%1000000n).padStart(6,"0").replace(/0+$/,"");
  return (units/1000000n).toLocaleString("en-IN")+(fraction?"."+fraction:"");
}
export const isCoinAmount = value => typeof value==="string" && /^\d+\.\d{6}$/.test(value);
export const isRewardSummary = r => Boolean(r) && isCoinAmount(r.coins) && isCount(r.customers) && isCount(r.transactions) && r.customers<=r.transactions;
const repeat = v => !!v && isCount(v.customers)&&isCount(v.repeat)&&v.repeat<=v.customers&&v.rate===rateFor(v.repeat,v.customers);
export function validRewards(r) {
  return isRewardSummary(r) && isCoinAmount(r.previousCoins) && !!r.penetration && isCount(r.penetration.eligibleTransactions) && isCount(r.penetration.rewardedTransactions) && r.penetration.rewardedTransactions<=r.penetration.eligibleTransactions && r.penetration.rate===rateFor(r.penetration.rewardedTransactions,r.penetration.eligibleTransactions) && repeat(r.repeat?.rewarded) && repeat(r.repeat?.unrewarded) && (r.averageCoins===null || isCoinAmount(r.averageCoins)) &&
    Array.isArray(r.daily) && r.daily.every(d=>isRewardSummary(d)&&/^\d{4}-\d{2}-\d{2}$/.test(d.date)) &&
    ["services","schemes","topEarners"].every(k=>Array.isArray(r[k])&&r[k].every(v=>isRewardSummary(v)&&typeof v.name==="string")) &&
    [r.daily,r.services].every(rows=>rows.reduce((n,row)=>n+coinUnits(row.coins),0n)===coinUnits(r.coins));
}
