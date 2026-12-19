import ApiError from "../../../utils/ApiError.js";
import { parsePaise } from "../money.js";

const disabled = () =>
  new ApiError(503, "BBPS payment is not enabled", [], "BBPS_PAYMENT_DISABLED");

// This release cannot settle terminal failures or refund them safely. Do not
// permit a real debit merely because someone changes environment variables.
const TERMINAL_FAILURE_CONTRACT_IMPLEMENTED = false;

// Explicit opt-in, with confirmed full-bill limits and provider fetch validity.
// Do not infer a live contract from the catalogue or a successful bill fetch.
export function readBbpsPaymentPolicy(env = process.env) {
  if (
    !TERMINAL_FAILURE_CONTRACT_IMPLEMENTED ||
    env.BBPS_READ_ENABLED !== "true" ||
    env.BBPS_PAYMENT_ENABLED !== "true" ||
    env.BBPS_STATUS_ENABLED !== "true" ||
    env.BBPS_PAYMENT_CONTRACT_CONFIRMED !== "true"
  )
    throw disabled();
  try {
    const minimum = parsePaise(env.BBPS_MIN_BILL_AMOUNT);
    const maximum = parsePaise(env.BBPS_MAX_BILL_AMOUNT);
    const fetchSeconds = Number(env.BBPS_PROVIDER_FETCH_VALIDITY_SECONDS);
    if (
      minimum > maximum ||
      !Number.isInteger(fetchSeconds) ||
      fetchSeconds < 1 ||
      typeof env.BBPS_FETCH_BINDING_SECRET !== "string" ||
      !/^[a-fA-F0-9]{64}$/.test(env.BBPS_FETCH_BINDING_SECRET) ||
      !env.INSPAY_USERNAME?.trim() ||
      !env.INSPAY_TOKEN?.trim()
    )
      throw disabled();
    return { minimum, maximum, fetchSeconds: Math.min(300, fetchSeconds) };
  } catch {
    throw disabled();
  }
}

export function bbpsPaymentAvailable(env, amountPaise) {
  try {
    const { minimum, maximum } = readBbpsPaymentPolicy(env);
    const amount = BigInt(amountPaise);
    return amount >= minimum && amount <= maximum;
  } catch {
    return false;
  }
}
