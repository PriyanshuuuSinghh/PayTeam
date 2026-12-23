export const metricKeys = ["attempts","successful","failed","refunded","reversed","cancelled","unresolved","reconciliationRequired","successfulPrincipalPaise"];
export const rateFor = (success, resolved) => resolved ? Math.round(success * 10000 / resolved) / 100 : null;
export const outcomeRate = m => rateFor(m.successful, m.successful + m.failed + m.refunded + m.reversed);
export const sumMatches = (rows, total, keys) => keys.every(key =>
  rows.reduce((sum, row) => sum + BigInt(row[key]), 0n) === BigInt(total[key]));
