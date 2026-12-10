import { getRuntimeEnvironment } from "../../../config/env.js";

export function developmentVerificationFeeWaiver(env = process.env) {
  if (env.DMT_DEV_VERIFICATION_FEE_WAIVER !== "true") return false;
  const runtime = getRuntimeEnvironment(env);
  if (
    !new Set(["development", "test"]).has(runtime) ||
    !env.APP_ENV ||
    env.APP_ENV !== runtime
  ) {
    throw new Error(
      "DMT_DEV_VERIFICATION_FEE_WAIVER is prohibited in production",
    );
  }
  return true;
}

export function canAffordVerificationFee(balance, chargePaise) {
  const raw = String(balance ?? "");
  if (!/^\d+\.\d{2}$/.test(raw) || !/^\d+$/.test(String(chargePaise)))
    return false;
  const [whole, fraction] = raw.split(".");
  return BigInt(whole) * 100n + BigInt(fraction) >= BigInt(chargePaise);
}
