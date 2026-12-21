import ApiError from "../../../utils/ApiError.js";
import { parsePaise } from "../money.js";

const disabled = () =>
  new ApiError(503, "BBPS payment is not enabled", [], "BBPS_PAYMENT_DISABLED");

// Default off: explicitly approve dispatch only on an authorized test or released deployment.
// The local enquiry window is provisional until the provider confirms its validity.
export function readBbpsPaymentPolicy(env = process.env) {
  if (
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
      minimum < 10000n ||
      maximum > 5000000n ||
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
