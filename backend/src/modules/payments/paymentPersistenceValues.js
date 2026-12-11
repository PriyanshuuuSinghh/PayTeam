import { createHash } from "node:crypto";
import { invalid } from "./payment.errors.js";

const MAX_WALLET_PAISE = 999999999999999999n;

function storedPaise(value, field) {
  const raw = String(value ?? "");
  if (!/^\d+$/.test(raw))
    throw invalid(`Stored ${field} is invalid`, "PAYMENT_AMOUNT_INVALID");
  return BigInt(raw);
}

function decimalToPaise(value) {
  const raw = String(value ?? "").trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(raw))
    throw invalid("Stored wallet balance is invalid", "WALLET_BALANCE_INVALID");
  const negative = raw.startsWith("-");
  const [whole, fraction = ""] = raw.replace(/^-/, "").split(".");
  const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return negative ? -paise : paise;
}

function paiseToDecimal(value) {
  const sign = value < 0n ? "-" : "";
  const magnitude = value < 0n ? -value : value;
  return `${sign}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, "0")}`;
}

function digest(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function parseJson(value) {
  if (value == null || typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export { MAX_WALLET_PAISE, storedPaise, decimalToPaise, paiseToDecimal, digest, parseJson };
