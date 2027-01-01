import ApiError from "../../../utils/ApiError.js";
import { normalizeCreditCardOperators } from "./inspay.client.js";

const CACHE_KEY = "bbps:inspay:operators:credit-card";
const CACHE_TTL_SECONDS = 300;

// The router/service passes the existing getRedisClient function. No new
// Redis connection, timer, dependency or frontend polling is introduced.
export function createInspayOperatorCatalogue({ client, getRedisClient, keyPrefix = "", cacheKey = CACHE_KEY }) {
  let refresh;
  const key = keyPrefix ? `${keyPrefix}:${cacheKey}` : cacheKey;
  async function load() {
    let redis;
    let raw;
    try {
      redis = await getRedisClient();
      raw = await redis.get(key);
    } catch {
      // Fail closed rather than multiply external calls while Redis is down.
      throw new ApiError(503, "Credit card catalogue is temporarily unavailable", [], "BBPS_CATALOGUE_UNAVAILABLE");
    }
    if (raw !== null) {
      try {
        const cached = JSON.parse(raw);
        const operators = normalizeCreditCardOperators(cached);
        if (operators.length === cached.length) return operators;
      } catch {
        // Corrupt entries are never returned; refresh from the provider.
      }
    }
    const operators = normalizeCreditCardOperators(await client.listOperators());
    try {
      await redis.set(key, JSON.stringify(operators), { EX: CACHE_TTL_SECONDS });
    } catch {
      throw new ApiError(503, "Credit card catalogue is temporarily unavailable", [], "BBPS_CATALOGUE_UNAVAILABLE");
    }
    return operators;
  }

  async function list() {
    if (!refresh) {
      refresh = load().finally(() => { refresh = undefined; });
    }
    return structuredClone(await refresh);
  }

  return Object.freeze({
    list,
    async requireOperator(opcode) {
      const operators = await list();
      if (!operators.some((operator) => operator.opcode === opcode)) {
        throw new ApiError(400, "Unsupported credit card issuer", [], "BBPS_OPERATOR_INVALID");
      }
      return opcode;
    },
  });
}

export { CACHE_KEY, CACHE_TTL_SECONDS };
