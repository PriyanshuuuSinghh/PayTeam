import { invalid, reconciliationRequired } from "./payment.errors.js";

// Callers validate scale and syntax before converting a non-negative decimal.
function decimalToUnits(value, scale) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(scale, "0"));
}

function calculateCoins(amountPaise, multiplier) {
  if (
    typeof amountPaise !== "bigint" ||
    amountPaise < 0n ||
    typeof multiplier !== "string" ||
    !/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(multiplier)
  ) {
    throw invalid(
      "Invalid payment amount or Coins multiplier",
      "PAYMENT_COINS_INVALID",
    );
  }
  const micros = amountPaise * decimalToUnits(multiplier, 4);
  const whole = micros / 1_000_000n;
  const fraction = String(micros % 1_000_000n).padStart(6, "0");
  return `${whole}.${fraction}`;
}

function parsePaise(value, field = "amount") {
  if (typeof value !== "string")
    throw invalid(`${field} must be a decimal string`);
  const raw = String(value).trim();
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(raw))
    throw invalid(`Invalid ${field}`);
  const paise = decimalToUnits(raw, 2);
  if (paise <= 0n) throw invalid(`${field} must be greater than zero`);
  return paise;
}

function unsigned(value) {
  if (!/^\d+$/.test(String(value ?? ""))) throw reconciliationRequired();
  return BigInt(value);
}
function formatPaise(value) {
  const n = unsigned(value);
  return `${n / 100n}.${String(n % 100n).padStart(2, "0")}`;
}
export { decimalToUnits, parsePaise, calculateCoins, unsigned, formatPaise };
