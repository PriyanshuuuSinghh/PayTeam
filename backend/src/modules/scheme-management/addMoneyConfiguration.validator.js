import ApiError from "../../utils/ApiError.js";

const GATEWAY_CODE = /^[A-Z]+_PG_[1-9]\d?$/;
const RULE_CODE = /^[A-Z][A-Z0-9_]{0,39}$/;
const AMOUNT = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;
const RATE = /^(?:0|[1-9]\d{0,5})(?:\.\d{1,4})?$/;

function bad(message) {
  throw new ApiError(400, message, [], "ADD_MONEY_CONFIGURATION_INVALID");
}

function parseAddMoneyConfiguration(body) {
  const allowed = [
    "enabled",
    "effectiveFrom",
    "effectiveTo",
    "currency",
    "roundingMode",
    "gatewaySelection",
    "gateways",
    "rules",
  ];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== allowed.length ||
    Object.keys(body).some((key) => !allowed.includes(key))
  ) {
    bad("Invalid Add Money configuration fields");
  }
  if (typeof body.enabled !== "boolean") bad("enabled must be true or false");
  if (body.currency !== "INR")
    bad("Only INR Add Money configurations are supported");
  if (!new Set(["HALF_UP", "DOWN"]).has(body.roundingMode))
    bad("roundingMode must be HALF_UP or DOWN");
  if (!new Set(["EXPLICIT", "PRIORITY"]).has(body.gatewaySelection))
    bad("gatewaySelection must be EXPLICIT or PRIORITY");
  const effectiveFrom = parseDate(body.effectiveFrom, "effectiveFrom", false);
  const effectiveTo =
    body.effectiveTo === null
      ? null
      : parseDate(body.effectiveTo, "effectiveTo", false);
  if (effectiveTo && Date.parse(effectiveTo) <= Date.parse(effectiveFrom))
    bad("effectiveTo must be later than effectiveFrom");

  if (
    !Array.isArray(body.gateways) ||
    body.gateways.length < 1 ||
    body.gateways.length > 9
  )
    bad("Select one or more known payment gateways");
  const gatewayCodes = new Set();
  const priorities = new Set();
  const gateways = body.gateways.map((gateway) => {
    if (
      !gateway ||
      typeof gateway !== "object" ||
      Array.isArray(gateway) ||
      Object.keys(gateway).length !== 3 ||
      Object.keys(gateway).some(
        (key) => !["code", "eligible", "priority"].includes(key),
      )
    ) {
      bad("Each gateway must include code, eligible and priority");
    }
    if (
      typeof gateway.code !== "string" ||
      !GATEWAY_CODE.test(gateway.code) ||
      gatewayCodes.has(gateway.code)
    )
      bad("Gateway codes must be known, unique identifiers");
    if (typeof gateway.eligible !== "boolean")
      bad("Gateway eligibility must be true or false");
    if (
      !Number.isSafeInteger(gateway.priority) ||
      gateway.priority < 1 ||
      gateway.priority > 65535
    )
      bad("Gateway priority must be between 1 and 65535");
    if (
      body.gatewaySelection === "PRIORITY" &&
      gateway.eligible &&
      priorities.has(gateway.priority)
    )
      bad("Eligible gateway priorities must be unique");
    gatewayCodes.add(gateway.code);
    if (gateway.eligible) priorities.add(gateway.priority);
    return {
      code: gateway.code,
      eligible: gateway.eligible,
      priority: gateway.priority,
    };
  });
  if (body.enabled && !gateways.some((gateway) => gateway.eligible))
    bad("Enabled configuration requires an eligible gateway");

  if (!Array.isArray(body.rules) || body.rules.length > 64)
    bad("rules must contain at most 64 entries");
  const ruleCodes = new Set();
  const rules = body.rules.map((rule, index) =>
    parseRule(rule, index, ruleCodes),
  );
  const rulesByCode = new Map(rules.map((rule) => [rule.code, rule]));
  for (const rule of rules) {
    if (
      rule.gatewayCode != null &&
      !gateways.some(
        (gateway) => gateway.code === rule.gatewayCode && gateway.eligible,
      )
    ) {
      bad(`Rule ${rule.code} is scoped to a gateway that is not eligible`);
    }
    if (rule.baseRuleCode) {
      const base = rulesByCode.get(rule.baseRuleCode);
      if (base.gatewayCode !== null && base.gatewayCode !== rule.gatewayCode) {
        bad(
          `Rule ${rule.code} cannot depend on a rule scoped to another gateway`,
        );
      }
    }
  }
  if (
    body.enabled &&
    rules.some(
      (rule) =>
        rule.calculationBase === "RULE_AMOUNT" &&
        !ruleCodes.has(rule.baseRuleCode),
    )
  ) {
    bad("Every rule base must refer to an earlier rule in this configuration");
  }
  return {
    enabled: body.enabled,
    effectiveFrom,
    effectiveTo,
    currency: body.currency,
    roundingMode: body.roundingMode,
    gatewaySelection: body.gatewaySelection,
    gateways,
    rules,
  };
}

function parseRule(rule, index, priorCodes) {
  const allowed = [
    "code",
    "name",
    "gatewayCode",
    "kind",
    "chargeCategory",
    "calculationType",
    "value",
    "calculationBase",
    "baseRuleCode",
    "effect",
  ];
  if (
    !rule ||
    typeof rule !== "object" ||
    Array.isArray(rule) ||
    Object.keys(rule).some((key) => !allowed.includes(key)) ||
    allowed
      .filter((key) => key !== "gatewayCode" && key !== "chargeCategory")
      .some((key) => !Object.hasOwn(rule, key))
  )
    bad("Invalid Add Money rule fields");
  if (
    typeof rule.code !== "string" ||
    !RULE_CODE.test(rule.code) ||
    priorCodes.has(rule.code)
  )
    bad("Rule codes must be unique uppercase identifiers");
  if (
    typeof rule.name !== "string" ||
    !rule.name.trim() ||
    [...rule.name.trim()].length > 100
  )
    bad("Rule name must contain 1 to 100 characters");
  if (
    rule.gatewayCode != null &&
    (typeof rule.gatewayCode !== "string" ||
      !GATEWAY_CODE.test(rule.gatewayCode))
  )
    bad("gatewayCode must be null or a known gateway identifier");
  const chargeCategory = rule.chargeCategory ?? null;
  if (
    rule.kind === "CHARGE" &&
    !new Set(["INSTANT_WALLET_LOAD", "OTHER"]).has(chargeCategory)
  )
    bad("CHARGE rules require an instant-load or other charge category");
  if (rule.kind !== "CHARGE" && chargeCategory !== null)
    bad("chargeCategory is only allowed for CHARGE rules");
  if (!new Set(["CHARGE", "TAX", "CASHBACK", "REWARD_POINTS"]).has(rule.kind))
    bad("Invalid rule kind");
  if (
    !new Set([
      "REQUESTED_AMOUNT",
      "CUSTOMER_PAYABLE",
      "MAIN_WALLET_CREDIT",
      "RULE_AMOUNT",
    ]).has(rule.calculationBase)
  )
    bad("Invalid calculation base");
  if (rule.calculationBase === "RULE_AMOUNT") {
    if (
      typeof rule.baseRuleCode !== "string" ||
      !priorCodes.has(rule.baseRuleCode)
    )
      bad("RULE_AMOUNT must refer to an earlier rule");
  } else if (rule.baseRuleCode !== null)
    bad("baseRuleCode is only allowed with RULE_AMOUNT");

  const monetary = rule.kind !== "REWARD_POINTS";
  const expectedTypes = monetary
    ? ["FIXED", "PERCENTAGE"]
    : ["FIXED_POINTS", "POINTS_PER_RUPEE"];
  if (!expectedTypes.includes(rule.calculationType))
    bad("Calculation type does not match the rule kind");
  const valuePattern = ["FIXED", "FIXED_POINTS"].includes(rule.calculationType)
    ? AMOUNT
    : RATE;
  if (
    typeof rule.value !== "string" ||
    !valuePattern.test(rule.value) ||
    !isPositiveDecimal(rule.value)
  )
    bad(
      "Rule value must be a positive decimal string with supported precision",
    );
  if (rule.calculationType === "FIXED_POINTS" && !/^\d+$/.test(rule.value))
    bad("FIXED_POINTS must be an integer string");

  const expectedEffect =
    rule.kind === "CHARGE" || rule.kind === "TAX"
      ? ["PAYABLE_ADD", "WALLET_CREDIT_DEDUCT"]
      : [rule.kind === "CASHBACK" ? "CASHBACK_CREDIT" : "POINTS_CREDIT"];
  if (!expectedEffect.includes(rule.effect))
    bad("Financial effect does not match the rule kind");
  const normalized = {
    code: rule.code,
    name: rule.name.trim(),
    gatewayCode: rule.gatewayCode ?? null,
    sequence: index + 1,
    kind: rule.kind,
    chargeCategory,
    calculationType: rule.calculationType,
    value: rule.value,
    calculationBase: rule.calculationBase,
    baseRuleCode: rule.baseRuleCode,
    // Accept the legacy input spelling for compatibility; persist deductions only.
    effect:
      rule.kind === "CHARGE" || rule.kind === "TAX"
        ? "WALLET_CREDIT_DEDUCT"
        : rule.effect,
  };
  priorCodes.add(rule.code);
  return normalized;
}

function isPositiveDecimal(value) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(`${whole}${fraction}`) > 0n;
}

function parseDate(value, field, nullable) {
  if (nullable && value === null) return null;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  ) {
    bad(`${field} must be an ISO 8601 UTC timestamp`);
  }
  const date = new Date(value);
  if (date.toISOString().slice(0, 19) !== value.slice(0, 19))
    bad(`${field} must be a real UTC calendar timestamp`);
  return date.toISOString();
}

export { parseAddMoneyConfiguration };
