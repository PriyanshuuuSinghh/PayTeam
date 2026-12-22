export const OUTCOMES = ["successful", "failed", "reversed", "refunded", "cancelled", "unresolved"];
export function count(value) {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid analytics count");
  return n;
}
export function paise(value) {
  const str = String(value ?? "0");
  if (!/^\d+$/.test(str)) throw new Error("Invalid analytics paise");
  return BigInt(str);
}
export function ratio(numerator, denominator) {
  return denominator ? Math.round(numerator * 10000 / denominator) / 100 : null;
}
export function emptyMetric() {
  return { attempts: 0, successful: 0, failed: 0, reversed: 0, refunded: 0,
    cancelled: 0, unresolved: 0, reconciliationRequired: 0, successfulPrincipalPaise: "0",
    successRate: null };
}
export function addMetric(target, row) {
  const attempts = count(row.attempts);
  const flagged = count(row.flagged);
  if (!OUTCOMES.includes(row.outcome) || flagged > attempts ||
      (row.outcome !== "successful" && paise(row.principal) !== 0n) ||
      (flagged && row.outcome !== "unresolved")) throw new Error("Invalid analytics outcome");
  target.attempts += attempts;
  target[row.outcome] += attempts;
  target.reconciliationRequired += flagged;
  target.successfulPrincipalPaise = (paise(target.successfulPrincipalPaise) + paise(row.principal)).toString();
  target.successRate = ratio(target.successful, target.successful + target.failed + target.reversed + target.refunded);
  return target;
}
export function compareMetric(current, previous) {
  const old = paise(previous.successfulPrincipalPaise);
  const delta = paise(current.successfulPrincipalPaise) - old;
  return {
    principalChangePercent: old ? Number(delta * 10000n / old) / 100 : null,
    successRateChangePoints: current.successRate === null || previous.successRate === null
      ? null : Math.round((current.successRate - previous.successRate) * 100) / 100,
  };
}
