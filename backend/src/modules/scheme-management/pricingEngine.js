import { calculateCoins, decimalToUnits } from "../payments/money.js";

const RATE_DENOMINATOR = 1_000_000n;
const ROUNDING_POLICY = "HALF_UP_TO_PAISE";

function calculateRule(amountPaise, rule) {
  if (rule.type === "disabled") return 0n;
  const rate = rule.type === "slab"
    ? rule.slabs.find(({ upTo }) => upTo === null || amountPaise <= decimalToUnits(upTo, 2))
    : rule;
  const raw = rate.type === "flat"
    ? decimalToUnits(rate.value, 2)
    : (amountPaise * decimalToUnits(rate.value, 4) + RATE_DENOMINATOR / 2n) / RATE_DENOMINATOR;
  if (rule.minimum !== undefined && raw < decimalToUnits(rule.minimum, 2)) return decimalToUnits(rule.minimum, 2);
  if (rule.maximum !== undefined && raw > decimalToUnits(rule.maximum, 2)) return decimalToUnits(rule.maximum, 2);
  return raw;
}

// Receives normalized rules from parsePricing and an integer principal in paise.
function calculatePricing(amountPaise, { charge, cashback, commission, instantCharge, coinsMultiplier }) {
  const chargePaise = calculateRule(amountPaise, charge);
  const cashbackPaise = calculateRule(amountPaise, cashback);
  const commissionPaise = calculateRule(amountPaise, commission ?? { type: "disabled" });
  const instantChargePaise = calculateRule(amountPaise, instantCharge ?? { type: "disabled" });
  return {
    currency: "INR",
    rounding: ROUNDING_POLICY,
    amountPaise: amountPaise.toString(),
    coinsMultiplier,
    coinsEarned: calculateCoins(amountPaise, coinsMultiplier),
    chargePaise: chargePaise.toString(),
    commissionPaise: commissionPaise.toString(),
    instantChargePaise: instantChargePaise.toString(),
    cashbackPaise: cashbackPaise.toString(),
    payablePaise: (amountPaise + chargePaise).toString(),
  };
}

export { calculatePricing };
