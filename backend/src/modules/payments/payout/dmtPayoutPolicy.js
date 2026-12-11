import ApiError from "../../../utils/ApiError.js";
import { DMT } from "../../scheme-management/transferPricing.js";

const MODES = new Set(["IMPS", "NEFT", "RTGS"]);
// PayTeam imposes no transaction or daily cap for DMT. Pricing, eligible
// balance, request validation and provider acceptance remain separate gates.
const MAX_PRINCIPAL_PAISE = "999999999999999999";

export function createDmtPayoutRepositoryResolver({
  payoutProvider,
  policyForMode,
  payoutRepositoryForMode,
}) {
  return (mode) => {
    if (!payoutProvider) {
      throw new ApiError(503, "DMT payouts are disabled", [], "NOT_CONFIGURED");
    }
    try {
      policyForMode(mode);
    } catch {
      throw new ApiError(
        503,
        "Approved DMT payout limits or mode are unavailable",
        [],
        "PAYOUT_POLICY_BLOCKED",
      );
    }
    return payoutRepositoryForMode(mode);
  };
}

export function configuredDmtPayoutPolicy(env = process.env, mode) {
  if (env.NIXASOFT_DMT_PAYOUT_ENABLED !== "true") return null;
  if (!MODES.has(mode) || !env.DMT_PAYOUT_ALLOWED_MODES?.split(",").map(v => v.trim()).includes(mode)) {
    throw new Error("DMT transfer mode is unavailable");
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(env.DMT_PAYOUT_POLICY_REVISION || "")) {
    throw new Error("DMT payout policy revision is invalid");
  }
  return Object.freeze({
    revision: env.DMT_PAYOUT_POLICY_REVISION, serviceCode: DMT, serviceId: DMT, mode, instant: true,
    quoteTtlSeconds: 300, minPrincipalPaise: "1", maxPrincipalPaise: MAX_PRINCIPAL_PAISE, minTransferPaise: "0",
    windows: [],
    assessEligibility: ({ beneficiary }) => beneficiary.gateway === "PAYTEAM_LOCAL_BANK" && Boolean(beneficiary.recipientId),
    calculateFees: ({ pricing }) => ({ feePaise: (BigInt(pricing.chargePaise) + BigInt(pricing.instantChargePaise)).toString(),
      taxPaise: "0", discountPaise: "0" }),
  });
}
