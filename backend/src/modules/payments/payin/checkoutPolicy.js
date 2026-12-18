import ApiError from "../../../utils/ApiError.js";
import { parsePaise } from "../money.js";
import { PAYIN_OPERATOR_CODES } from "../../schemes/serviceCatalogue.js";

const HOSTED_POLICY = "PG5_HOSTED_METHODS_V2";
const LEGACY_HOSTED_POLICY = "PG5_HOSTED_METHODS_INITIATION_V1";
const SETTLEMENT_TYPES = new Set(["T_PLUS_1", "INSTANT"]);
const T1_DELAY_HOURS = 24;
function readT1DelayHours(env) {
  const delay = Number(env.PAYTEAM_PG5_T1_MIN_DELAY_HOURS ?? T1_DELAY_HOURS);
  if (delay !== T1_DELAY_HOURS) throw unavailable();
  return T1_DELAY_HOURS;
}
const unavailable = () =>
  new ApiError(
    503,
    "Payment method mapping or settlement policy is not configured",
    [],
    "PG5_POLICY_UNAVAILABLE",
  );
function readCheckoutPolicy(env = process.env) {
  const confirmed = env.PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED;
  const uniformCodes = (env.PAYTEAM_PG5_UNIFORM_OPERATOR_CODES || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .sort();
  const validCode = (code) =>
    /^[A-Za-z0-9_-]{1,64}$/.test(code) && code !== "PG5_CHECKOUT";
  const uniform = confirmed === "false" && uniformCodes.length > 0;
  if (
    (!uniform && confirmed !== "true") ||
    (confirmed === "true" && uniformCodes.length)
  )
    throw unavailable();
  if (
    uniform &&
    (uniformCodes.length > 100 ||
      new Set(uniformCodes).size !== uniformCodes.length ||
      uniformCodes.some((code) => !validCode(code)))
  )
    throw unavailable();
  let minimum, maximum, modes;
  try {
    minimum = parsePaise(env.PAYTEAM_PG5_MIN_AMOUNT);
    maximum = parsePaise(env.PAYTEAM_PG5_MAX_AMOUNT);
    modes = JSON.parse(
      env.PAYTEAM_PG5_PROVIDER_MODE_MAP || (uniform ? "{}" : "null"),
    );
  } catch {
    throw unavailable();
  }
  const delay = readT1DelayHours(env);
  if (
    minimum > maximum ||
    !modes ||
    typeof modes !== "object" ||
    Array.isArray(modes)
  )
    throw unavailable();
  const entries = Object.entries(modes).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (
    (uniform ? entries.length !== 0 : !entries.length) ||
    entries.length > 100 ||
    entries.some(
      ([mode, code]) =>
        !mode ||
        mode.length > 64 ||
        mode.trim() !== mode ||
        /[\x00-\x1f\x7f]/.test(mode) ||
        typeof code !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(code) ||
        code === "PG5_CHECKOUT",
    )
  )
    throw unavailable();
  return {
    minimumPaise: minimum.toString(),
    maximumPaise: maximum.toString(),
    t1MinimumDelayHours: delay,
    modeMappings: entries.map(([mode, operatorCode]) => ({
      mode,
      operatorCode,
    })),
    ...(uniform ? { uniformOperatorCodes: uniformCodes } : {}),
  };
}
function isProductionPaymentRuntime(env) {
  return (
    env.APP_ENV?.trim() === "production" ||
    env.NODE_ENV?.trim() === "production"
  );
}
function assertSilverSettlementContract(gatewayCode, env) {
  if (
    isProductionPaymentRuntime(env) &&
    /^SILVER_PG_[1235]$/.test(gatewayCode) &&
    env["NIXASOFT_" + gatewayCode + "_SETTLEMENT_CONFIRMED"] !== "true"
  ) {
    throw new ApiError(
      503,
      "Provider settlement contract has not been approved for production",
      [],
      "PG5_POLICY_UNAVAILABLE",
    );
  }
}
export function statusPricingPrefix(gatewayCode) {
  return /^SILVER_PG_[125]$/.test(gatewayCode) ? gatewayCode.replace("SILVER_PG_", "PG") : null;
}
function readGatewayCheckoutPolicy(gatewayCode, env, policyEnv) {
  const pg1 = gatewayCode === "SILVER_PG_1";
  const prefix = statusPricingPrefix(gatewayCode);
  const statusApproval = pg1
    ? env.PAYTEAM_PG1_CALLBACK_PRICING
    : prefix && env["PAYTEAM_" + prefix + "_STATUS_METHODS_CONFIRMED"];
  if (prefix && !pg1 && ![undefined, "", "true", "false"].includes(statusApproval))
    throw unavailable();
  if (statusApproval === "true") {
    // PG1 retains its original switches and development-only pending policy.
    // PG2/5 approval explicitly covers the complete shared instrument contract.
    const approved =
      env["NIXASOFT_" + gatewayCode + "_SETTLEMENT_CONFIRMED"] === "true" &&
      env["PAYTEAM_" + prefix + "_CHECKOUT_METHODS_CONFIRMED"] === "true" &&
      (!pg1 || env.PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED === "true");
    const development =
      pg1 &&
      env.APP_ENV === "development" &&
      (env.NODE_ENV === undefined || env.NODE_ENV === "development");
    if (
      (!approved && !development) ||
      (policyEnv.PAYTEAM_PG5_UNIFORM_OPERATOR_CODES || "").trim() ||
      (pg1 && !["", "{}"].includes((policyEnv.PAYTEAM_PG5_PROVIDER_MODE_MAP || "").trim()))
    )
      throw unavailable();
    const corporateSubtypes = pg1
      ? (env.PAYTEAM_PG1_CORPORATE_SUBTYPES || "").split(",").map(x => x.trim()).filter(Boolean).sort()
      : ["business", "commercial"];
    if (
      corporateSubtypes.some((x) => !["business", "commercial"].includes(x)) ||
      new Set(corporateSubtypes).size !== corporateSubtypes.length ||
      (approved &&
        (corporateSubtypes.length !== 2 ||
          corporateSubtypes[0] !== "business" ||
          corporateSubtypes[1] !== "commercial"))
    )
      throw unavailable();
    // A retained map may still serve deferred historical orders. Never apply
    // it to a new status-priced snapshot.
    const policy = readCheckoutPolicy({
      ...policyEnv,
      PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
      PAYTEAM_PG5_PROVIDER_MODE_MAP: JSON.stringify(
        Object.fromEntries(PAYIN_OPERATOR_CODES.map((code) => [code, code])),
      ),
    });
    return {
      ...policy,
      callbackOperatorPricing: true,
      corporateSubtypes,
      verificationPending: !approved,
    };
  }
  const policy = readCheckoutPolicy(policyEnv);
  assertSilverSettlementContract(gatewayCode, env);
  // Old uniform snapshots are still reconciled by resolveVerifiedMethod.
  // New production orders must identify the actual operator.
  if (isProductionPaymentRuntime(env) && policy.uniformOperatorCodes)
    throw unavailable();
  if (
    gatewayCode === "SILVER_PG_1" ||
    (isProductionPaymentRuntime(env) &&
      /^SILVER_PG_[1235]$/.test(gatewayCode))
  ) {
    const codes = new Set(
      policy.uniformOperatorCodes ??
        policy.modeMappings.map((item) => item.operatorCode),
    );
    if (
      codes.size !== PAYIN_OPERATOR_CODES.length ||
      PAYIN_OPERATOR_CODES.some((code) => !codes.has(code))
    )
      throw unavailable();
  }
  return policy;
}
function useDeferredStandardPricing(gatewayCode, env, policy) {
  // Limit this cutover to the requested Silver 5 local development flow.
  // Never replace a confirmed method-specific production configuration.
  return (
    gatewayCode === "SILVER_PG_5" &&
    env.APP_ENV === "development" &&
    (env.NODE_ENV === undefined || env.NODE_ENV === "development") &&
    Boolean(policy.uniformOperatorCodes)
  );
}
function assertStandardMethods(methods) {
  const codes = methods.map((method) => method.operator.code);
  if (
    codes.length !== PAYIN_OPERATOR_CODES.length ||
    PAYIN_OPERATOR_CODES.some(
      (code) => codes.filter((value) => value === code).length !== 1,
    )
  ) {
    throw new ApiError(
      409,
      "Publish pricing for all five standard payment methods",
      [],
      "PG5_METHOD_PRICING_INCOMPLETE",
    );
  }
}
function validateHostedSelection(amount, settlementType) {
  if (!SETTLEMENT_TYPES.has(settlementType))
    throw new ApiError(
      400,
      "Choose T+1 or Instant",
      [],
      "SETTLEMENT_TYPE_REQUIRED",
    );
  const paise = parsePaise(amount);
  if (paise % 1000n === 0n)
    throw new ApiError(
      400,
      "Choose a non-round amount before reviewing charges",
      [],
      "PG5_NON_ROUND_AMOUNT_REQUIRED",
    );
  return paise;
}
function enforceAmountLimits(paise, policy) {
  if (
    paise < BigInt(policy.minimumPaise) ||
    paise > BigInt(policy.maximumPaise)
  )
    throw new ApiError(
      400,
      "Amount is outside the permitted payment limits",
      [],
      "PG5_AMOUNT_LIMIT",
    );
}
function isConfirmedPg5Operator(code, env = process.env) {
  try {
    const policy = readCheckoutPolicy(env);
    return policy.uniformOperatorCodes
      ? policy.uniformOperatorCodes.includes(code)
      : policy.modeMappings.some((mapping) => mapping.operatorCode === code);
  } catch {
    return false;
  }
}
function assertMappedMethods(methods, policy) {
  const expected = new Set(
    policy.uniformOperatorCodes ??
      policy.modeMappings.map((x) => x.operatorCode),
  );
  const actual = new Set(methods.map((x) => x.operator.code));
  if (
    methods.length !== actual.size ||
    expected.size !== actual.size ||
    [...expected].some((code) => !actual.has(code))
  )
    throw new ApiError(
      409,
      "Publish pricing for every confirmed hosted payment method",
      [],
      "PG5_METHOD_PRICING_INCOMPLETE",
    );
}
// Uniform pricing is an explicit merchant policy applying to every method the
// hosted checkout actually offers. It is not a claim about provider mode codes.
function uniformMethod(methods, policy) {
  if (
    !Array.isArray(policy.uniformOperatorCodes) ||
    !policy.uniformOperatorCodes.length ||
    !Array.isArray(policy.modeMappings) ||
    policy.modeMappings.length ||
    !Array.isArray(methods)
  )
    return null;
  try {
    assertMappedMethods(methods, policy);
  } catch {
    return null;
  }
  const first = methods[0];
  const money = /^(0|[1-9]\d*)\.\d{2}$/;
  const coins = /^(0|[1-9]\d*)\.\d{6}$/;
  const fields = [
    "serviceCharge",
    "instantCharge",
    "totalCharges",
    "walletCredit",
    "coinsEarned",
  ];
  if (
    !first ||
    !fields.every(
      (key) =>
        typeof first[key] === "string" &&
        (key === "coinsEarned" ? coins : money).test(first[key]),
    ) ||
    !methods.every((method) =>
      fields.every((key) => method[key] === first[key]),
    )
  )
    return null;
  return {
    ...first,
    operator: { id: null, code: "PG5_UNIFORM", name: "All checkout methods" },
  };
}
function assertUniformPricing(methods, policy) {
  if (policy.uniformOperatorCodes && !uniformMethod(methods, policy)) {
    throw new ApiError(
      409,
      "Uniform checkout requires identical service charge, applicable instant charge, wallet credit and coins for all configured operators",
      [],
      "PG5_UNIFORM_PRICING_MISMATCH",
    );
  }
}
function storedHostedCalculation(row) {
  const raw = row?.calculation_snapshot;
  const snapshot = typeof raw === "string" ? JSON.parse(raw) : raw;
  return [HOSTED_POLICY, LEGACY_HOSTED_POLICY].includes(snapshot?.policy)
    ? snapshot
    : null;
}
function resolveVerifiedMethod(snapshot, mode, confirmedPolicy = null) {
  if (snapshot?.policy !== HOSTED_POLICY) return null;
  if (snapshot.deferredMethodVerification === true) {
    // Preserve the original charges. A later independently confirmed provider
    // map may identify the original method, but cannot change its pricing.
    if (
      !confirmedPolicy ||
      confirmedPolicy.uniformOperatorCodes ||
      !Array.isArray(confirmedPolicy.modeMappings)
    )
      return null;
    try {
      assertStandardMethods(snapshot.methods);
      assertMappedMethods(snapshot.methods, confirmedPolicy);
    } catch {
      return null;
    }
    if (typeof mode !== "string" || !mode) return null;
    const matches = confirmedPolicy.modeMappings.filter(
      (item) => item.mode === mode,
    );
    if (matches.length !== 1) return null;
    const methods = snapshot.methods.filter(
      (method) => method.operator.code === matches[0].operatorCode,
    );
    return methods.length === 1 ? methods[0] : null;
  }
  if (snapshot.uniformOperatorCodes !== undefined)
    return uniformMethod(snapshot.methods, snapshot);
  if (typeof mode !== "string" || !mode) return null;
  const matches = snapshot.modeMappings.filter((x) => x.mode === mode);
  if (matches.length !== 1) return null;
  const methods = snapshot.methods.filter(
    (x) => x.operator.code === matches[0].operatorCode,
  );
  return methods.length === 1 ? methods[0] : null;
}
export {
  HOSTED_POLICY,
  LEGACY_HOSTED_POLICY,
  SETTLEMENT_TYPES,
  T1_DELAY_HOURS,
  readT1DelayHours,
  readCheckoutPolicy,
  validateHostedSelection,
  enforceAmountLimits,
  assertMappedMethods,
  assertUniformPricing,
  isConfirmedPg5Operator,
  storedHostedCalculation,
  resolveVerifiedMethod,
  useDeferredStandardPricing,
  assertStandardMethods,
  readGatewayCheckoutPolicy,
  isProductionPaymentRuntime,
  assertSilverSettlementContract,
};
