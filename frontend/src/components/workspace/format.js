export const count = new Intl.NumberFormat("en-IN");

export function formatMoney(amount) {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(amount ?? "");
  if (!match) return null;
  const [, sign, whole, fraction] = match;
  return `${sign}₹${count.format(BigInt(whole))}.${fraction}`;
}

// Keep fractional Coins exact; never round through Number.
export function formatCoins(value) {
  if (typeof value !== "string") return "—";
  const match = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(value ?? "");
  if (!match) return "—";
  const [, sign, whole, fraction = ""] = match;
  const decimal = fraction.replace(/0+$/, "");
  return sign + count.format(BigInt(whole)) + (decimal ? "." + decimal : "");
}

export function metricState(result) {
  if (result?.failed) return "Could not refresh";
  return result?.loading ? "Loading…" : "Unavailable";
}
