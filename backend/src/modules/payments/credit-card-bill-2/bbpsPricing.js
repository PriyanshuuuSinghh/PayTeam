import ApiError from "../../../utils/ApiError.js";
import { parsePaise } from "../money.js";
import { calculatePricing } from "../../scheme-management/pricingEngine.js";
import { parseActivePricing } from "../../scheme-management/schemePricing.validator.js";
import { PROVIDER_FEE_PAISE } from "./inspay.client.js";

export const BBPS_SERVICE_CODE = "BBPS";
export const BBPS_OPERATOR_CODE = "CREDIT_CARD";

// This is a consumer of the existing pricing engine, not a new calculator.
// The caller must supply the authoritative published scheme pricing row.
export function quoteCreditCardBill(amount, configuration) {
  const pricing = parseActivePricing(configuration);
  if (!["flat", "percentage", "disabled"].includes(pricing.charge.type) ||
      pricing.instantCharge !== null || pricing.cashback.type !== "disabled") {
    throw new ApiError(409, "BBPS requires flat or percentage service charges and Coins only", [], "BBPS_PRICING_INVALID");
  }
  const billPaise = parsePaise(amount);
  const result = calculatePricing(billPaise, pricing);
  return {
    billPaise: result.amountPaise,
    serviceChargePaise: result.chargePaise,
    customerPayablePaise: result.payablePaise,
    providerFeePaise: PROVIDER_FEE_PAISE.toString(),
    providerRequiredPaise: (billPaise + PROVIDER_FEE_PAISE).toString(),
    coinsMultiplier: result.coinsMultiplier,
    coinsEarned: result.coinsEarned,
  };
}

export function assertSufficientBalances(quote, availableCustomerPaise, availableProviderPaise) {
  if (typeof availableCustomerPaise !== "bigint" || availableCustomerPaise < BigInt(quote.customerPayablePaise)) {
    throw new ApiError(409, "Insufficient available main wallet balance", [], "BBPS_INSUFFICIENT_WALLET");
  }
  if (typeof availableProviderPaise !== "bigint" || availableProviderPaise < BigInt(quote.providerRequiredPaise)) {
    // Do not reveal the merchant wallet balance to the customer.
    throw new ApiError(503, "Credit card payments are temporarily unavailable", [], "BBPS_PROVIDER_FUNDS_UNAVAILABLE");
  }
}
