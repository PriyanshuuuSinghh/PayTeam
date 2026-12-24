export function assertVerificationBilling(env = process.env) {
  if (env.DMT_DEV_VERIFICATION_FEE_WAIVER === "true")
    throw new Error("DMT_DEV_VERIFICATION_FEE_WAIVER is prohibited");
}

export function canAffordVerificationFee(balance, chargePaise) {
  const raw = String(balance ?? "");
  if (!/^\d+\.\d{2}$/.test(raw) || !/^\d+$/.test(String(chargePaise)))
    return false;
  const [whole, fraction] = raw.split(".");
  return BigInt(whole) * 100n + BigInt(fraction) >= BigInt(chargePaise);
}
