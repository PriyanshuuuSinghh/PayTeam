import { createHash } from "node:crypto";
import redisConnection from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";

const PAGE_CACHE_TTL_SECONDS = 30;
const VERSION_KEY = `${getRedisConfig().keyPrefix}:users:directory:version`;

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function getVersion(client) {
  const version = await client.get(VERSION_KEY);
  return version || "0";
}

function pageKey(version, scope, filters, page, pageSize) {
  return `${getRedisConfig().keyPrefix}:users:directory:${version}:${digest({
    scope, filters, page, pageSize,
  })}`;
}

// Read-through cache: fetch only the page the administrator requested.
async function loadCachedPage({ scope, filters, page, pageSize, loadPage, getClient = redisConnection.getRedisClient }) {
  let client;
  let key;

  try {
    client = await getClient();
    const version = await getVersion(client);
    key = pageKey(version, scope, filters, page, pageSize);
    const cached = await client.get(key);
    if (cached) return JSON.parse(cached);
  } catch {
    // Redis is optional. Fall back to the database if the cache cannot be read.
    client = null;
  }

  // Keep database errors outside the Redis catch block: never retry a database
  // read merely because writing its result to Redis failed.
  const result = await loadPage(page);
  if (client && key) {
    try {
      await client.set(key, JSON.stringify(result), { EX: PAGE_CACHE_TTL_SECONDS });
    } catch {
      // The requested result remains valid even if caching fails.
    }
  }

  return result;
}

async function invalidateUsersDirectoryCache() {
  try {
    const client = await redisConnection.getRedisClient();
    await client.incr(VERSION_KEY);
    await client.expire(VERSION_KEY, 60 * 60 * 24 * 7);
  } catch {
    // Cache invalidation must not turn a committed user mutation into an API failure.
  }
}

export { loadCachedPage, invalidateUsersDirectoryCache };
