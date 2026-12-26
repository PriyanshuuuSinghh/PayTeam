import ApiError from "../../../utils/ApiError.js";
import { parsePaise } from "../money.js";
import { calculatePricing } from "../../scheme-management/pricingEngine.js";
import { parseActivePricing } from "../../scheme-management/schemePricing.validator.js";
import { PROVIDER_FEE_PAISE } from "./inspay.client.js";

export const BBPS_SERVICE_CODE = "BBPS";
export const BBPS_2_SERVICE_CODE = "BBPS_2";
export const BBPS_SERVICE_CODES = Object.freeze([BBPS_SERVICE_CODE, BBPS_2_SERVICE_CODE]);
export const BBPS_OPERATOR_CODE = "CREDIT_CARD";

// This is a consumer of the existing pricing engine, not a new calculator.
// The caller must supply the authoritative published scheme pricing row.
export function validateBbpsPricing(configuration) {
  const pricing = parseActivePricing(configuration);
  if (
    !["flat", "percentage", "disabled"].includes(pricing.charge.type) ||
    pricing.instantCharge !== null ||
    pricing.cashback.type !== "disabled"
  ) {
    throw new ApiError(
      409,
      "BBPS requires flat or percentage service charges and Coins only",
      [],
      "BBPS_PRICING_INVALID",
    );
  }
  return pricing;
}

export function requireBbpsPricing(operators) {
  const matches = operators.filter(
    ({ code, approved }) => code === BBPS_OPERATOR_CODE && approved === true,
  );
  if (matches.length !== 1 || !matches[0].pricing)
    throw new ApiError(
      409,
      "Publish Credit Card pricing before using BBPS",
      [],
      "BBPS_PRICING_REQUIRED",
    );
  try {
    return { ...matches[0], pricing: validateBbpsPricing(matches[0].pricing) };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    throw new ApiError(
      409,
      "Publish valid Credit Card pricing before using BBPS",
      [],
      "BBPS_PRICING_INVALID",
    );
  }
}

export function quoteCreditCardBill(amount, configuration, providerFee = PROVIDER_FEE_PAISE) {
  const pricing = validateBbpsPricing(configuration);
  const billPaise = parsePaise(amount);
  const result = calculatePricing(billPaise, pricing);
  return {
    billPaise: result.amountPaise,
    serviceChargePaise: result.chargePaise,
    customerPayablePaise: result.payablePaise,
    providerFeePaise: providerFee === null ? null : providerFee.toString(),
    providerRequiredPaise: providerFee === null ? null : (billPaise + providerFee).toString(),
    coinsMultiplier: result.coinsMultiplier,
    coinsEarned: result.coinsEarned,
  };
}

export function assertSufficientCustomerBalance(quote, availableCustomerPaise) {
  if (
    typeof availableCustomerPaise !== "bigint" ||
    availableCustomerPaise < BigInt(quote.customerPayablePaise)
  ) {
    throw new ApiError(
      409,
      "Insufficient available main wallet balance",
      [],
      "BBPS_INSUFFICIENT_WALLET",
    );
  }
}

// Price the customer's selected principal, never the fetched outstanding balance.
// The bill's minimum due is informational; the platform minimum is independent.
export function quoteBbpsAmount(snapshot, amount, policy) {
  let paise;
  try {
    paise = parsePaise(amount);
  } catch {
    throw new ApiError(400, "Enter a valid payment amount", [], "BBPS_INPUT_INVALID");
  }
  const outstanding = BigInt(snapshot.outstandingPaise);
  if (paise < policy.minimum || paise > policy.maximum || paise > outstanding)
    throw new ApiError(409, "Payment amount is outside the allowed range", [], "BBPS_AMOUNT_UNSUPPORTED");
  return quoteCreditCardBill(amount, snapshot.pricing);
}
