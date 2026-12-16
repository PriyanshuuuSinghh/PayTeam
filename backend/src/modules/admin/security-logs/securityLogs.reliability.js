import { createHash } from "node:crypto";

// One lock per affected account/network scope. Sort keys to prevent deadlocks.
// The lock name contains no raw account ID or IP address. A failed lock must
// not silently fall back to an unlocked risk read/write.
export function riskIpAddress(value) {
  return value && !/^127\./.test(value) &&
    !["::1", "0:0:0:0:0:0:0:1"].includes(value) ? value : null;
}

export function riskLockNames(event) {
  if ((event.stage ?? "outcome") !== "outcome") return [];
  const scopes = [];
  if (event.userId) scopes.push(`user:${event.userId}`);
  if (event.status === "failed" && riskIpAddress(event.ipAddress)) {
    scopes.push(`ip:${event.ipAddress}`);
  }
  return scopes.map(scope => createHash("sha256").update(`payteam:security-log:v1:${scope}`).digest("hex")).sort();
}

export async function withRiskLocks(db, event, work) {
  const names = riskLockNames(event);
  if (!names.length) return work(db);
  const connection = await db.getConnection();
  const acquired = [];
  let discard = false;
  try {
    for (const name of names) {
      let row;
      try {
        [[row]] = await connection.execute("SELECT GET_LOCK(?, 1) AS acquired", [name]);
      } catch (error) {
        // A disconnected request could have acquired the lock on the server.
        discard = true;
        throw error;
      }
      if (Number(row?.acquired) !== 1) throw new Error("Security risk lock unavailable");
      acquired.push(name);
    }
    // The pool uses autocommit here. The INSERT commits before releasing the
    // locks, so the next request observes it, even in another Node process.
    return await work(connection);
  } finally {
    for (const name of acquired.reverse()) {
      try {
        const [[row]] = await connection.execute("SELECT RELEASE_LOCK(?) AS released", [name]);
        if (Number(row?.released) !== 1) discard = true;
      } catch { discard = true; }
    }
    // Never return a connection with a potentially held advisory lock.
    if (discard) connection.destroy();
    else connection.release();
  }
}

// Bounded in-process operational monitoring. This is not a durable queue.
// Allow authentication to complete if auditing stalls, but make failures visible.
export function createAuditMonitor({ maxInFlight = 6, maxQueued = 32, deadlineMs = 2500,
  report = code => console.error(`[PayTeam security audit] ${code}`) } = {}) {
  const counters = { saved: 0, failed: 0, timedOut: 0, saturated: 0, metadataUnavailable: 0 };
  const startedAt = new Date().toISOString();
  let lastFailureAt = null;
  let inFlight = 0;
  const pending = [];
  function failure(code) {
    counters[code] += 1;
    lastFailureAt = new Date().toISOString();
    try { report(code); } catch { /* Monitoring must not break authentication. */ }
  }
  function drain() {
    while (inFlight < maxInFlight && pending.length) {
      const job = pending.shift();
      inFlight += 1;
      void job();
    }
  }
  async function run(work) {
    if (inFlight >= maxInFlight && pending.length >= maxQueued) {
      failure("saturated");
      return false;
    }
    let timer;
    const operation = new Promise(resolve => {
      pending.push(async () => {
        try {
          const written = await work();
          if (written !== false) counters.saved += 1;
          resolve(written !== false);
        } catch {
          failure("failed");
          resolve(false);
        } finally {
          inFlight -= 1;
          drain();
        }
      });
      drain();
    });
    try {
      return await Promise.race([operation, new Promise(resolve => {
        timer = setTimeout(() => { failure("timedOut"); resolve(false); }, deadlineMs);
      })]);
    } finally { clearTimeout(timer); }
  }
  return {
    run,
    metadataUnavailable: () => failure("metadataUnavailable"),
    snapshot: () => ({ ...counters, inFlight, queued: pending.length, startedAt, lastFailureAt }),
  };
}

export const auditMonitor = createAuditMonitor();

export function retentionDays(env = process.env) {
  const raw = env.PAYTEAM_SECURITY_LOG_RETENTION_DAYS?.trim();
  if (!raw) return null;
  if (!/^\d{1,4}$/.test(raw) || Number(raw) < 30 || Number(raw) > 3650) {
    throw new Error("Invalid security log retention policy");
  }
  return Number(raw);
}
