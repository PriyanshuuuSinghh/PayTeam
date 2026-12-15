// Display-only nearby suggestions; the user must explicitly choose the exact payable amount.
export function isRoundAmount(value) {
  return (
    /^(?:0|[1-9]\d{0,9})(?:\.0{1,2})?$/.test(value) &&
    Number(value) > 0 &&
    Number(value) % 10 === 0
  );
}
export function nearbyAmounts(value, random = Math.random, limits = {}) {
  if (!isRoundAmount(value)) return [];
  const original = Number(value);
  const minimum =
    limits.minimum == null ? 100 : Math.max(100, Number(limits.minimum));
  const maximum = limits.maximum == null ? 9999999999 : Number(limits.maximum);
  if (
    !Number.isFinite(minimum) ||
    !Number.isFinite(maximum) ||
    minimum > maximum ||
    original < minimum ||
    original > maximum
  )
    return [];
  const candidates = [-5, -4, -3, -2, -1, 1, 2, 3, 4, 5]
    .map((delta) => original + delta)
    .filter(
      (amount) =>
        amount > 0 &&
        amount <= 9999999999 &&
        amount >= minimum &&
        amount <= maximum &&
        amount % 10 !== 0,
    );
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  return candidates
    .slice(0, 5)
    .sort((a, b) => a - b)
    .map(String);
}

export function withinAmountLimits(value, limits) {
  if (
    typeof value !== "string" ||
    !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value) ||
    !limits ||
    limits.minimum == null ||
    limits.maximum == null
  )
    return false;
  const amount = Number(value);
  const minimum = Math.max(100, Number(limits.minimum));
  const maximum = Number(limits.maximum);
  return (
    Number.isFinite(minimum) &&
    Number.isFinite(maximum) &&
    amount > 0 &&
    amount >= minimum &&
    amount <= maximum
  );
}
