import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";
import ApiError from "../../../utils/ApiError.js";

// Shared Redis, not an in-memory limiter: multiple app instances must observe
// the same per-customer cooldown. Limits are provisional development defaults.
export function createPg5Throttle({ getClient = getRedisClient, getPrefix = () => getRedisConfig().keyPrefix } = {}) {
  return async (userId, operation) => {
    const seconds = operation === "preview" ? 1 : operation === "initiate" ? 3 : 10;
    if (typeof userId !== "string" || !/^[1-9]\d{0,19}$/.test(userId) || !["preview", "initiate", "refresh"].includes(operation)) {
      throw new ApiError(400, "Invalid payment request");
    }
    let result;
    try {
      const redis = await getClient();
      result = await redis.set(`${getPrefix()}:pg5:cooldown:${operation}:${userId}`, "1", { NX: true, EX: seconds });
    } catch {
      throw new ApiError(503, "Payment service is temporarily unavailable", [], "PG5_UNAVAILABLE");
    }
    if (result === null) throw new ApiError(429, "Please wait before retrying the payment request", [], "PG5_RATE_LIMITED");
    if (result !== "OK") throw new ApiError(503, "Payment service is temporarily unavailable", [], "PG5_UNAVAILABLE");
  };
}
