import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";
import ApiError from "../../../utils/ApiError.js";

// The callback is only an untrusted hint. Bound aggregate receipt work across
// API instances without assuming provider IPs or proxy headers. This is a
// provisional development limit, not a provider authentication contract.
const CALLBACK_WINDOW_SECONDS = 60;
const CALLBACK_LIMIT = 600;
const COUNT_RECEIPT = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return count
`;

export function createCallbackThrottle(
  scope,
  {
    getClient = getRedisClient,
    getPrefix = () => getRedisConfig().keyPrefix,
  } = {},
) {
  return async () => {
    let count;
    try {
      const redis = await getClient();
      count = await redis.eval(COUNT_RECEIPT, {
        keys: [`${getPrefix()}:${scope}:callback:receipts`],
        arguments: [String(CALLBACK_WINDOW_SECONDS)],
      });
    } catch {
      throw new ApiError(
        503,
        "Callback unavailable",
        [],
        `${scope.toUpperCase()}_CALLBACK_UNAVAILABLE`,
      );
    }
    if (!Number.isSafeInteger(count) || count < 1)
      throw new ApiError(
        503,
        "Callback unavailable",
        [],
        `${scope.toUpperCase()}_CALLBACK_UNAVAILABLE`,
      );
    if (count > CALLBACK_LIMIT)
      throw new ApiError(
        429,
        "Too many callback requests",
        [],
        `${scope.toUpperCase()}_CALLBACK_RATE_LIMITED`,
      );
  };
}
