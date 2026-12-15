import { calculateCoins, decimalToUnits } from "../payments/money.js";
import ApiError from "../../utils/ApiError.js";

const RATE_DENOMINATOR = 1_000_000n;
const ROUNDING_POLICY = "HALF_UP_TO_PAISE";

function calculateRule(amountPaise, rule) {
  if (rule.type === "disabled") return 0n;
  const rate =
    rule.type === "slab"
      ? rule.slabs.find(
          ({ upTo }) => upTo === null || amountPaise <= decimalToUnits(upTo, 2),
        )
      : rule;
  const raw =
    rate.type === "flat"
      ? decimalToUnits(rate.value, 2)
      : (amountPaise * decimalToUnits(rate.value, 4) + RATE_DENOMINATOR / 2n) /
        RATE_DENOMINATOR;
  if (rule.minimum !== undefined && raw < decimalToUnits(rule.minimum, 2))
    return decimalToUnits(rule.minimum, 2);
  if (rule.maximum !== undefined && raw > decimalToUnits(rule.maximum, 2))
    return decimalToUnits(rule.maximum, 2);
  return raw;
}

// Receives normalized rules from parsePricing and an integer principal in paise.
function calculatePricing(
  amountPaise,
  { charge, cashback, instantCharge, coinsMultiplier },
) {
  const chargePaise = calculateRule(amountPaise, charge);
  const cashbackPaise = calculateRule(amountPaise, cashback);
  const instantChargePaise = calculateRule(
    amountPaise,
    instantCharge ?? { type: "disabled" },
  );
  return {
    currency: "INR",
    rounding: ROUNDING_POLICY,
    amountPaise: amountPaise.toString(),
    coinsMultiplier,
    coinsEarned: calculateCoins(amountPaise, coinsMultiplier),
    chargePaise: chargePaise.toString(),
    commissionPaise: "0", // Legacy response contract only; no commission calculation.
    instantChargePaise: instantChargePaise.toString(),
    cashbackPaise: cashbackPaise.toString(),
    payablePaise: (amountPaise + chargePaise).toString(),
  };
}

// Wallet loads are gross-inclusive. Settlement speed is explicit; the generic
// historical pricing contract remains unchanged for existing callers.
function calculateWalletLoadPricing(
  amountPaise,
  configuration,
  settlementType,
) {
  if (settlementType !== "T_PLUS_1" && settlementType !== "INSTANT") {
    throw new ApiError(
      400,
      "Choose T+1 or Instant wallet loading",
      [],
      "SETTLEMENT_TYPE_REQUIRED",
    );
  }
  if (typeof amountPaise !== "bigint" || amountPaise <= 0n) {
    throw new ApiError(400, "Payment amount must be positive");
  }
  if (configuration.cashback && configuration.cashback.type !== "disabled") {
    throw new ApiError(
      409,
      "Monetary cashback is not supported for wallet loading",
    );
  }
  const result = calculatePricing(amountPaise, {
    ...configuration,
    cashback: { type: "disabled" },
    instantCharge:
      settlementType === "INSTANT" ? configuration.instantCharge : null,
  });
  const deductions =
    BigInt(result.chargePaise) + BigInt(result.instantChargePaise);
  if (deductions >= amountPaise)
    throw new ApiError(
      409,
      "Wallet credit must be positive",
      [],
      "WALLET_LOAD_PRICING_INVALID",
    );
  return {
    currency: result.currency,
    rounding: result.rounding,
    settlementType,
    amountPaise: result.amountPaise,
    payablePaise: result.amountPaise,
    serviceChargePaise: result.chargePaise,
    instantChargePaise: result.instantChargePaise,
    totalChargePaise: deductions.toString(),
    walletCreditPaise: (amountPaise - deductions).toString(),
    coinsMultiplier: result.coinsMultiplier,
    coinsEarned: result.coinsEarned,
  };
}

export { calculatePricing, calculateWalletLoadPricing };
