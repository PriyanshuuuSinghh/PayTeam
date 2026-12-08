import { DMT } from "../../scheme-management/transferPricing.js";

const MODES = new Set(["IMPS", "NEFT", "RTGS"]);
const STATUSES = ["PENDING", "UNKNOWN", "SUCCESS"];

function paise(env, key) {
  const value = env[key];
  if (typeof value !== "string" || !/^[1-9]\d{0,17}$/.test(value)) throw new Error(`${key} must be positive integer paise`);
  return value;
}

function count(env, key) {
  const value = Number(env[key]);
  if (!Number.isSafeInteger(value) || value < 1 || value > 100000) throw new Error(`${key} must be a positive count`);
  return value;
}

export function configuredDmtPayoutPolicy(env = process.env, mode) {
  if (env.NIXASOFT_DMT_PAYOUT_ENABLED !== "true") return null;
  if (!MODES.has(mode) || !env.DMT_PAYOUT_ALLOWED_MODES?.split(",").map(v => v.trim()).includes(mode)) {
    throw new Error("DMT transfer mode is unavailable");
  }
  const min = paise(env, "DMT_PAYOUT_MIN_PAISE");
  const max = paise(env, "DMT_PAYOUT_MAX_PAISE");
  const daily = paise(env, "DMT_PAYOUT_DAILY_MAX_PAISE");
  const maxCount = count(env, "DMT_PAYOUT_DAILY_MAX_COUNT");
  if (BigInt(max) < BigInt(min) || BigInt(daily) < BigInt(max) ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(env.DMT_PAYOUT_POLICY_REVISION || "")) {
    throw new Error("DMT payout limits or policy revision are invalid");
  }
  return Object.freeze({
    revision: env.DMT_PAYOUT_POLICY_REVISION, serviceCode: DMT, serviceId: DMT, mode, instant: true,
    quoteTtlSeconds: 300, minPrincipalPaise: min, maxPrincipalPaise: max,
    windows: [{ seconds: 86400, maxCount, maxPrincipalPaise: daily, statuses: STATUSES }],
    assessEligibility: ({ beneficiary }) => beneficiary.gateway === "PAYTEAM_LOCAL_BANK" && Boolean(beneficiary.recipientId),
    calculateFees: ({ pricing }) => ({ feePaise: (BigInt(pricing.chargePaise) + BigInt(pricing.instantChargePaise)).toString(),
      taxPaise: "0", discountPaise: "0" }),
  });
}
