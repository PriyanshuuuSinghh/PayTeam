import ApiError from "../../utils/ApiError.js";
import { decimalToUnits } from "../payments/money.js";
import { parsePricing } from "./schemePricing.validator.js";

export const DMT = "DMT";
const VERIFY = "DMT_ACCOUNT_VERIFY";
const slabs = [
  {
    code: "DMT_PAYOUT_1",
    minimum: "100.00",
    maximum: "10000.00",
    basis: "₹100.00–₹10,000.00",
  },
  {
    code: "DMT_PAYOUT_2",
    minimum: "10000.01",
    maximum: "50000.00",
    basis: "₹10,000.01–₹50,000.00",
  },
  {
    code: "DMT_PAYOUT_3",
    minimum: "50000.01",
    maximum: "100000.00",
    basis: "₹50,000.01–₹1,00,000.00",
  },
].map((row) => ({
  ...row,
  low: decimalToUnits(row.minimum, 2),
  high: decimalToUnits(row.maximum, 2),
}));
const required = new Set([VERIFY, ...slabs.map((row) => row.code)]);

export function dmtOperatorBasis(code) {
  return code === VERIFY
    ? "Per beneficiary verification"
    : slabs.find((row) => row.code === code)?.basis;
}

export const unavailable = () =>
  new ApiError(
    409,
    "Published DMT pricing is unavailable",
    [],
    "TRANSFER_PRICING_UNAVAILABLE",
  );

export function validateDmtOperator(code, input) {
  const pricing = parsePricing(input);
  const flatOrNone = (rule) =>
    rule.type === "disabled" ||
    (rule.type === "flat" && Object.keys(rule).length === 2);
  if (
    !required.has(code) ||
    !flatOrNone(pricing.charge) ||
    (pricing.instantCharge &&
      (code === VERIFY || !flatOrNone(pricing.instantCharge))) ||
    pricing.cashback.type !== "disabled" ||
    pricing.commission.type !== "disabled" ||
    pricing.coinsMultiplier !== "0.0000"
  ) {
    throw new ApiError(
      400,
      "DMT requires a flat or no charge. Only payout slabs can have an instant charge.",
      [],
      "TRANSFER_PRICING_INVALID",
    );
  }
  return pricing;
}

export function requireDmtPricing(operators) {
  const pricing = new Map();
  try {
    for (const { code, approved, pricing: price } of operators) {
      if (!approved || !required.has(code)) continue;
      if (pricing.has(code)) throw unavailable();
      pricing.set(code, validateDmtOperator(code, price));
    }
    if (pricing.size !== required.size) throw unavailable();
    if (
      slabs.some(
        ({ low, high }, index) =>
          low <= 0n ||
          high < low ||
          (index > 0 && low !== slabs[index - 1].high + 1n),
      )
    )
      throw unavailable();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    throw new ApiError(
      409,
      "Save valid pricing for Account Verify and all three DMT payout slabs before enabling or publishing DMT.",
      [],
      "TRANSFER_PRICING_REQUIRED",
    );
  }
  return pricing;
}

export function calculateTransferPricing(version, operators, request) {
  const verification = request?.service === "ACCOUNT_VERIFY";
  const payout =
    request?.service === DMT &&
    Object.keys(request).length === 3 &&
    typeof request.instant === "boolean" &&
    typeof request.principal === "string" &&
    /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(request.principal);
  if (!payout && !(verification && Object.keys(request).length === 1)) {
    throw new ApiError(
      400,
      "Specify a DMT payout principal and speed or request only Account Verify.",
      [],
      "TRANSFER_PRICING_INVALID",
    );
  }
  const prices = requireDmtPricing(operators);
  const principal = payout ? decimalToUnits(request.principal, 2) : 0n;
  const matches = payout
    ? slabs.filter((row) => row.low <= principal && principal <= row.high)
    : [];
  if (payout && matches.length !== 1) {
    throw new ApiError(
      409,
      "Principal does not match one DMT slab",
      [],
      "DMT_SLAB_UNAVAILABLE",
    );
  }
  const [slab] = matches;
  const operatorCode = slab?.code ?? VERIFY;
  const { charge, instantCharge } = prices.get(operatorCode);
  const fixedAmount = (rule) =>
    rule?.type === "flat" ? decimalToUnits(rule.value, 2) : 0n;
  const fee = fixedAmount(charge);
  const instant = payout && request.instant ? fixedAmount(instantCharge) : 0n;
  return {
    schemaVersion: 1,
    schemeId: version.schemeId,
    versionDomain: "SCHEME",
    versionId: version.id,
    versionNumber: version.versionNumber,
    service: DMT,
    event: payout ? "PAYOUT" : "ACCOUNT_VERIFY",
    operatorCode,
    currency: "INR",
    slab: slab ? { minimum: slab.minimum, maximum: slab.maximum } : null,
    principalPaise: principal.toString(),
    chargePaise: fee.toString(),
    instantChargePaise: instant.toString(),
    pricingSubtotalPaise: (principal + fee + instant).toString(),
  };
}
