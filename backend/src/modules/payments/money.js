import { invalid } from "./payment.errors.js";

// Callers validate scale and syntax before converting a non-negative decimal.
function decimalToUnits(value, scale) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(scale, "0"));
}

function calculateCoins(amountPaise, multiplier) {
  if (typeof amountPaise !== "bigint" || amountPaise < 0n || typeof multiplier !== "string" ||
      !/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(multiplier)) {
    throw invalid("Invalid payment amount or Coins multiplier", "PAYMENT_COINS_INVALID");
  }
  const micros = amountPaise * decimalToUnits(multiplier, 4);
  const whole = micros / 1_000_000n;
  const fraction = String(micros % 1_000_000n).padStart(6, "0");
  return `${whole}.${fraction}`;
}

function parsePaise(value, field = "amount") {
  if (typeof value !== "string") throw invalid(`${field} must be a decimal string`);
  const raw = String(value).trim();
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(raw)) throw invalid(`Invalid ${field}`);
  const paise = decimalToUnits(raw, 2);
  if (paise <= 0n) throw invalid(`${field} must be greater than zero`);
  return paise;
}

function parseFlatPaise(value) {
  if (typeof value !== "string") throw invalid("Flat charge must be a decimal string");
  const raw = String(value).trim();
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(raw)) throw invalid("Invalid flat charge");
  return decimalToUnits(raw, 2);
}

function percentToBasisPoints(value) {
  if (typeof value !== "string") throw invalid("Percentage rate must be a decimal string");
  const raw = String(value).trim();
  if (!/^(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(raw)) throw invalid("Invalid percentage rate");
  return decimalToUnits(raw, 2);
}

function calculateConfiguredAmount(amountPaise, config) {
  if (!config || !["percentage", "flat"].includes(config.type)) throw invalid("Missing or invalid rate configuration", "RATE_CONFIGURATION_INVALID");
  if (config.type === "flat") return parseFlatPaise(config.value);
  const basisPoints = percentToBasisPoints(config.value);
  const numerator = amountPaise * basisPoints;
  if (numerator % 10000n !== 0n) {
    throw invalid("Rate result requires an approved rounding policy", "ROUNDING_POLICY_UNRESOLVED");
  }
  return numerator / 10000n;
}

function calculateOperatorCharges({ amount, serviceCharge, instantCharge = null, commissions = [], coinsMultiplier = "0" }) {
  const amountPaise = parsePaise(amount);
  const servicePaise = calculateConfiguredAmount(amountPaise, serviceCharge);
  const instantPaise = instantCharge == null ? 0n : calculateConfiguredAmount(amountPaise, instantCharge);
  const commissionBreakdown = commissions.map(({ userId, hierarchyLevel, type, value }) => ({
    userId,
    hierarchyLevel,
    amountPaise: calculateConfiguredAmount(amountPaise, { type, value }).toString(),
  }));
  return {
    amountPaise: amountPaise.toString(),
    coinsEarned: calculateCoins(amountPaise, coinsMultiplier),
    serviceChargePaise: servicePaise.toString(),
    instantChargePaise: instantPaise.toString(),
    totalInitiatorChargePaise: (servicePaise + instantPaise).toString(),
    settlementMode: instantCharge == null ? "T_PLUS_1" : "INSTANT",
    commissions: commissionBreakdown,
  };
}

export { decimalToUnits, parsePaise, calculateCoins, calculateConfiguredAmount, calculateOperatorCharges };
