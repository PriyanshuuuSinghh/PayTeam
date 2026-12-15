import ApiError from "../../utils/ApiError.js";

const MAX_PAISE = 999999999999n;
const MAX_UNSIGNED_BIGINT = 18446744073709551615n;
const PERCENT_DENOMINATOR = 1000000n; // percentage values are stored to 4 decimal places

function unavailable(message = "Add Money pricing is unavailable") {
  return new ApiError(503, message, [], "ADD_MONEY_CONFIGURATION_UNAVAILABLE");
}

function parsePaise(value) {
  if (
    typeof value !== "string" ||
    !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value)
  ) {
    throw new ApiError(
      400,
      "requestedAmount must be an INR decimal string with up to two decimal places",
      [],
      "AMOUNT_INVALID",
    );
  }
  const [whole, fraction = ""] = value.split(".");
  const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (paise <= 0n || paise > MAX_PAISE)
    throw new ApiError(
      400,
      "requestedAmount is outside the supported range",
      [],
      "AMOUNT_INVALID",
    );
  return paise;
}

function calculateAddMoney({
  configuration,
  requestedAmount,
  context = {},
  calculatedAt = new Date(),
}) {
  const requested = parsePaise(requestedAmount);
  if (
    !configuration ||
    configuration.enabled !== true ||
    configuration.status !== "published" ||
    configuration.serviceEnabled !== true
  ) {
    throw unavailable(
      "Add Money is disabled for the applicable published scheme version",
    );
  }
  const at = new Date(calculatedAt);
  if (!Number.isFinite(at.getTime()))
    throw unavailable("Calculation time is invalid");
  const from = new Date(configuration.effectiveFrom).getTime();
  const to =
    configuration.effectiveTo == null
      ? Infinity
      : new Date(configuration.effectiveTo).getTime();
  if (!Number.isFinite(from) || at.getTime() < from || at.getTime() >= to)
    throw unavailable("Add Money pricing is outside its effective dates");
  if (
    !Array.isArray(configuration.gateways) ||
    !Array.isArray(configuration.rules) ||
    !["HALF_UP", "DOWN"].includes(configuration.roundingMode) ||
    !["EXPLICIT", "PRIORITY"].includes(configuration.gatewaySelection)
  ) {
    throw unavailable("Add Money pricing configuration is incomplete");
  }
  const selectedGateway = selectGateway(configuration, context);
  const payable = { amount: requested };
  let walletCredit = requested;
  let cashback = 0n;
  let rewardPoints = 0n;
  const evaluated = new Map();
  const breakdown = { charges: [], taxes: [], cashback: [], rewards: [] };
  const orderedRules = configuration.rules
    .filter(
      (rule) =>
        rule.gatewayCode == null || rule.gatewayCode === selectedGateway.code,
    )
    .sort((a, b) => Number(a.sequence) - Number(b.sequence));

  for (const rule of orderedRules) {
    const base = readBase(rule, requested, payable, walletCredit, evaluated);
    const amount = calculateRule(rule, base, configuration.roundingMode);
    evaluated.set(rule.code, amount);
    if (rule.kind === "CHARGE" || rule.kind === "TAX") {
      // Add Money is gross-inclusive: the entered amount is always payable.
      // Legacy published PAYABLE_ADD rules retain their rates, but their
      // financial effect is now a wallet deduction. Record the applied effect.
      if (!["PAYABLE_ADD", "WALLET_CREDIT_DEDUCT"].includes(rule.effect))
        throw unavailable("Invalid Add Money charge effect");
      if (amount >= walletCredit)
        throw unavailable(
          `Rule ${rule.code} leaves no positive main-wallet credit`,
        );
      walletCredit -= amount;
      breakdown[rule.kind === "CHARGE" ? "charges" : "taxes"].push(
        ruleProjection({ ...rule, effect: "WALLET_CREDIT_DEDUCT" }, amount),
      );
    } else if (rule.kind === "CASHBACK") {
      cashback += amount;
      breakdown.cashback.push(ruleProjection(rule, amount));
    } else {
      rewardPoints += amount;
      breakdown.rewards.push(ruleProjection(rule, amount));
    }
  }
  if (
    payable.amount <= 0n ||
    payable.amount > MAX_PAISE ||
    walletCredit <= 0n ||
    cashback > MAX_PAISE ||
    walletCredit + cashback > MAX_PAISE ||
    rewardPoints > MAX_UNSIGNED_BIGINT
  ) {
    throw unavailable(
      "Calculated payment amounts are outside the supported range",
    );
  }

  const eligibleGateways = configuration.gateways
    .filter((item) => item.eligible === true)
    .sort((a, b) => Number(a.priority) - Number(b.priority))
    .map((item) => ({
      code: item.code,
      classification: item.classification,
      priority: Number(item.priority),
      operationallyAvailable: item.operationallyAvailable === true,
    }));
  const chargeTotal = sumAmounts(breakdown.charges);
  const taxTotal = sumAmounts(breakdown.taxes);
  return {
    scheme: {
      id: String(configuration.schemeId),
      code: configuration.schemeCode,
      name: configuration.schemeName,
    },
    schemeVersion: {
      id: String(configuration.schemeVersionId),
      number: Number(configuration.schemeVersionNumber),
      configurationReference: String(configuration.configurationId),
      revision: Number(configuration.revision),
      effectiveFrom: new Date(configuration.effectiveFrom).toISOString(),
      effectiveTo:
        configuration.effectiveTo == null
          ? null
          : new Date(configuration.effectiveTo).toISOString(),
    },
    schemeAssignmentSource:
      configuration.customerSchemeResolution?.source ?? null,
    service: {
      code: configuration.serviceCode,
      name: configuration.serviceName,
    },
    selectedGateway: {
      code: selectedGateway.code,
      classification: selectedGateway.classification,
      priority: Number(selectedGateway.priority),
      operationallyAvailable: selectedGateway.operationallyAvailable === true,
    },
    eligibleGateways,
    requestedAmount: formatRupees(requested),
    charges: breakdown.charges.map((item) => ({
      ...item,
      amount: formatRupees(BigInt(item.amountPaise)),
    })),
    taxes: breakdown.taxes.map((item) => ({
      ...item,
      amount: formatRupees(BigInt(item.amountPaise)),
    })),
    totalCharges: formatRupees(chargeTotal),
    totalTaxes: formatRupees(taxTotal),
    totalCustomerPayable: formatRupees(payable.amount),
    netMainWalletCredit: formatRupees(walletCredit),
    cashback: {
      amount: formatRupees(cashback),
      amountPaise: cashback.toString(),
    },
    rewardPoints: rewardPoints.toString(),
    totalMainWalletCredit: formatRupees(walletCredit + cashback),
    currency: configuration.currency,
    rounding: {
      mode: configuration.roundingMode,
      moneyUnit: "PAISE",
      pointUnit: "WHOLE_POINTS",
      percentPrecision: "0.0001 percent",
    },
    breakdown,
    calculatedAt: at.toISOString(),
  };
}

function selectGateway(configuration, context) {
  const eligible = configuration.gateways.filter(
    (gateway) => gateway.eligible === true,
  );
  if (!eligible.length)
    throw unavailable("No payment gateway is eligible for this scheme version");
  if (configuration.gatewaySelection === "EXPLICIT") {
    if (context.gatewayCode === undefined)
      throw new ApiError(
        400,
        "A payment gateway must be selected",
        [],
        "GATEWAY_SELECTION_REQUIRED",
      );
    const selected = eligible.find(
      (gateway) => gateway.code === context.gatewayCode,
    );
    if (!selected)
      throw new ApiError(
        400,
        "Selected payment gateway is not eligible",
        [],
        "GATEWAY_NOT_ELIGIBLE",
      );
    return selected;
  }
  const priority = Math.min(
    ...eligible.map((gateway) => Number(gateway.priority)),
  );
  const preferred = eligible.filter(
    (gateway) => Number(gateway.priority) === priority,
  );
  if (preferred.length !== 1)
    throw unavailable("Payment gateway priority is ambiguous");
  if (context.gatewayCode !== undefined) {
    const requested = eligible.find(
      (gateway) => gateway.code === context.gatewayCode,
    );
    if (!requested)
      throw new ApiError(
        400,
        "Selected payment gateway is not eligible",
        [],
        "GATEWAY_NOT_ELIGIBLE",
      );
    if (requested.code !== preferred[0].code)
      throw new ApiError(
        400,
        "Selected gateway does not match the configured priority",
        [],
        "GATEWAY_PRIORITY_MISMATCH",
      );
  }
  return preferred[0];
}

function readBase(rule, requested, payable, walletCredit, evaluated) {
  if (rule.calculationBase === "REQUESTED_AMOUNT") return requested;
  if (rule.calculationBase === "CUSTOMER_PAYABLE") return payable.amount;
  if (rule.calculationBase === "MAIN_WALLET_CREDIT") return walletCredit;
  const base = evaluated.get(rule.baseRuleCode);
  if (base === undefined)
    throw unavailable(`Rule ${rule.code} refers to a missing or later rule`);
  return base;
}

function calculateRule(rule, basePaise, roundingMode) {
  if (
    !["FIXED", "PERCENTAGE", "FIXED_POINTS", "POINTS_PER_RUPEE"].includes(
      rule.calculationType,
    )
  )
    throw unavailable(`Rule ${rule.code} has an invalid calculation type`);
  if (rule.calculationType === "FIXED") return parseFixedPaise(rule.value);
  if (rule.calculationType === "PERCENTAGE")
    return divideRounded(
      basePaise * parseScaled(rule.value, 4, rule.code),
      PERCENT_DENOMINATOR,
      roundingMode,
    );
  if (rule.calculationType === "FIXED_POINTS") {
    if (!/^\d+(?:\.0+)?$/.test(String(rule.value)))
      throw unavailable(`Rule ${rule.code} has invalid points`);
    return BigInt(String(rule.value).split(".")[0]);
  }
  return divideRounded(
    basePaise * parseScaled(rule.value, 4, rule.code),
    PERCENT_DENOMINATOR,
    roundingMode,
  );
}

function parseFixedPaise(value) {
  if (
    typeof value !== "string" ||
    !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/.test(value)
  )
    throw unavailable("Fixed charge is invalid");
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > 2 && /[1-9]/.test(fraction.slice(2)))
    throw unavailable("Fixed charge has sub-paise precision");
  return BigInt(whole) * 100n + BigInt(fraction.slice(0, 2).padEnd(2, "0"));
}

function parseScaled(value, scale, code) {
  const pattern =
    scale === 4
      ? /^(?:0|[1-9]\d{0,5})(?:\.\d{1,4})?$/
      : /^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/;
  if (typeof value !== "string" || !pattern.test(value))
    throw unavailable(`Rule ${code} has invalid precision`);
  const [whole, fraction = ""] = value.split(".");
  return (
    BigInt(whole) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, "0"))
  );
}

function divideRounded(numerator, denominator, mode) {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return mode === "HALF_UP" && remainder * 2n >= denominator
    ? quotient + 1n
    : quotient;
}

function ruleProjection(rule, amount) {
  return {
    code: rule.code,
    name: rule.name,
    gatewayCode: rule.gatewayCode ?? null,
    kind: rule.kind,
    chargeCategory: rule.chargeCategory ?? null,
    effect: rule.effect,
    calculationType: rule.calculationType,
    calculationBase: rule.calculationBase,
    amountPaise: amount.toString(),
  };
}

function formatRupees(paise) {
  return `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
}
function sumAmounts(items) {
  return items.reduce((total, item) => total + BigInt(item.amountPaise), 0n);
}

export { calculateAddMoney, parsePaise, formatRupees, unavailable };
