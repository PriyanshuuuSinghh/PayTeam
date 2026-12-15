import { createHash, randomUUID } from "node:crypto";
import { getRedisClient } from "../../../config/redis.js";
import { getRedisConfig } from "../../../config/env.js";

const PAGE_CACHE_TTL_SECONDS = 30;
const WARM_LOCK_TTL_SECONDS = 20;
const LOOKAHEAD_PAGES = 3;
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
    scope,
    filters,
    page,
    pageSize,
  })}`;
}

async function loadCachedPage({ scope, filters, page, pageSize, loadPage }) {
  let client;
  let version = "1";
  let key;

  try {
    client = await getRedisClient();
    version = await getVersion(client);
    key = pageKey(version, scope, filters, page, pageSize);
    const cached = await client.get(key);
    if (cached) {
      const result = JSON.parse(cached);
      scheduleLookahead({
        client,
        version,
        scope,
        filters,
        page,
        pageSize,
        result,
        loadPage,
      });
      return result;
    }
  } catch {
    // Redis is an optimization. The primary database request must still work.
    client = null;
  }

  if (client && key) {
    const lockKey = `${key}:warming`;
    const lockToken = randomUUID();
    let lockAcquired = false;
    try {
      lockAcquired = Boolean(
        await client.set(lockKey, lockToken, {
          NX: true,
          EX: WARM_LOCK_TTL_SECONDS,
        }),
      );
      if (!lockAcquired) {
        for (let attempt = 0; attempt < 15; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 40));
          const cached = await client.get(key);
          if (cached) return JSON.parse(cached);
        }
      }
      const cached = await client.get(key);
      if (cached) return JSON.parse(cached);
      const result = await loadPage(page);
      await client.set(key, JSON.stringify(result), {
        EX: PAGE_CACHE_TTL_SECONDS,
      });
      scheduleLookahead({
        client,
        version,
        scope,
        filters,
        page,
        pageSize,
        result,
        loadPage,
      });
      return result;
    } catch {
      // Fall through to the database if Redis or serialization fails.
    } finally {
      if (lockAcquired) {
        try {
          if ((await client.get(lockKey)) === lockToken)
            await client.del(lockKey);
        } catch {
          // The lock expires automatically.
        }
      }
    }
  }

  return loadPage(page);
}

function scheduleLookahead(context) {
  setImmediate(() => {
    void warmLookahead(context);
  });
}

async function warmLookahead({
  client,
  version,
  scope,
  filters,
  page,
  pageSize,
  result,
  loadPage,
}) {
  const lastPage = Number(result?.pagination?.totalPages || 0);
  const jobs = [];

  for (
    let nextPage = page + 1;
    nextPage <= Math.min(lastPage, page + LOOKAHEAD_PAGES);
    nextPage += 1
  ) {
    jobs.push(
      (async () => {
        const key = pageKey(version, scope, filters, nextPage, pageSize);
        const lockKey = `${key}:warming`;
        const lockToken = randomUUID();
        let lockAcquired = false;
        try {
          if (await client.get(key)) return;
          lockAcquired = Boolean(
            await client.set(lockKey, lockToken, {
              NX: true,
              EX: WARM_LOCK_TTL_SECONDS,
            }),
          );
          if (!lockAcquired) return;
          // Recheck after acquiring the lock in case another request filled the cache.
          if (await client.get(key)) return;
          const warmed = await loadPage(nextPage);
          await client.set(key, JSON.stringify(warmed), {
            EX: PAGE_CACHE_TTL_SECONDS,
          });
        } catch {
          // Background warming is best-effort and never affects the requested page.
        } finally {
          if (lockAcquired) {
            try {
              const owner = await client.get(lockKey);
              if (owner === lockToken) await client.del(lockKey);
            } catch {
              // The lock expires automatically if Redis is unavailable.
            }
          }
        }
      })(),
    );
  }
  await Promise.allSettled(jobs);
}

async function invalidateUsersDirectoryCache() {
  try {
    const client = await getRedisClient();
    await client.incr(VERSION_KEY);
    await client.expire(VERSION_KEY, 60 * 60 * 24 * 7);
  } catch {
    // Cache invalidation must not turn a committed user mutation into an API failure.
  }
}

export { loadCachedPage, invalidateUsersDirectoryCache };
