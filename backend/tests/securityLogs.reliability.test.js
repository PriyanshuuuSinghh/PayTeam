import assert from "node:assert/strict";
import { test } from "node:test";
import { createAuditMonitor, retentionDays, riskLockNames, withRiskLocks } from "../src/modules/admin/security-logs/securityLogs.reliability.js";

const failedEvent = { status: "failed", stage: "outcome", userId: "7", ipAddress: "203.0.113.12" };
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("risk scope keys are deterministic, sorted, and exclude OTP-only and loopback IP events", () => {
  const keys = riskLockNames(failedEvent);
  assert.equal(keys.length, 2);
  assert.deepEqual(keys, [...keys].sort());
  assert.ok(keys.every(key => /^[a-f0-9]{64}$/.test(key)));
  assert.deepEqual(riskLockNames({ ...failedEvent, stage: "otp_resend" }), []);
  assert.deepEqual(riskLockNames({ ...failedEvent, userId: null, ipAddress: "127.0.0.2" }), []);
  assert.deepEqual(riskLockNames({ ...failedEvent, status: "success" }), riskLockNames({ ...failedEvent, ipAddress: null }));
});

test("risk read and write execute under ordered connection-scoped locks", async () => {
  const calls = [];
  const connection = {
    execute: async (sql, [key]) => {
      calls.push([sql, key]);
      return [[sql.includes("GET_LOCK") ? { acquired: 1 } : { released: 1 }]];
    },
    release: () => calls.push(["release"]),
    destroy: () => assert.fail("unexpected destroy"),
  };
  const result = await withRiskLocks({ getConnection: async () => connection }, failedEvent, async db => {
    assert.equal(db, connection);
    calls.push(["read-and-write"]);
    return 42;
  });
  const [first, second] = riskLockNames(failedEvent);
  assert.equal(result, 42);
  assert.deepEqual(calls, [
    ["SELECT GET_LOCK(?, 1) AS acquired", first], ["SELECT GET_LOCK(?, 1) AS acquired", second],
    ["read-and-write"], ["SELECT RELEASE_LOCK(?) AS released", second], ["SELECT RELEASE_LOCK(?) AS released", first], ["release"],
  ]);
});

test("failed second lock never writes unlocked and releases the first lock", async () => {
  let acquired = 0;
  let released = 0;
  let returned = false;
  const connection = {
    execute: async sql => sql.includes("GET_LOCK") ? [[{ acquired: ++acquired === 1 ? 1 : 0 }]] : (released++, [[{ released: 1 }]]),
    release: () => { returned = true; },
    destroy: () => assert.fail("unexpected destroy"),
  };
  await assert.rejects(withRiskLocks({ getConnection: async () => connection }, failedEvent, () => assert.fail("unlocked write")), /lock unavailable/);
  assert.equal(released, 1);
  assert.equal(returned, true);
});

test("uncertain advisory-lock acquisition or release discards the pooled connection", async () => {
  for (const acquisitionFails of [true, false]) {
    let destroyed = 0;
    const connection = {
      execute: async sql => {
        if (sql.includes("GET_LOCK")) {
          if (acquisitionFails) throw new Error("connection interrupted");
          return [[{ acquired: 1 }]];
        }
        throw new Error("connection interrupted");
      },
      release: () => assert.fail("potentially locked connection returned"),
      destroy: () => { destroyed++; },
    };
    const operation = withRiskLocks({ getConnection: async () => connection }, failedEvent, async () => "saved");
    if (acquisitionFails) await assert.rejects(operation);
    else assert.equal(await operation, "saved");
    assert.equal(destroyed, 1);
  }
});

test("monitor waits for a write, handles failed writes, and exposes only generic counters", async () => {
  const codes = [];
  const monitor = createAuditMonitor({ report: code => codes.push(code) });
  const gate = deferred();
  let completed = false;
  const operation = monitor.run(() => gate.promise).then(value => { completed = true; return value; });
  await flush();
  assert.equal(completed, false);
  gate.resolve(true);
  assert.equal(await operation, true);
  assert.equal(await monitor.run(() => { throw new Error("private error text"); }), false);
  assert.equal(await monitor.run(() => false), false);
  monitor.metadataUnavailable();
  assert.equal(monitor.snapshot().saved, 1);
  assert.equal(monitor.snapshot().failed, 1);
  assert.equal(monitor.snapshot().metadataUnavailable, 1);
  assert.deepEqual(codes, ["failed", "metadataUnavailable"]);
  assert.doesNotMatch(JSON.stringify(monitor.snapshot()), /private error text/);
});

test("bounded monitor queues normal bursts, reports timeouts and saturation, then drains", async () => {
  const codes = [];
  const monitor = createAuditMonitor({ maxInFlight: 1, maxQueued: 1, deadlineMs: 15, report: code => codes.push(code) });
  const gate = deferred();
  const first = monitor.run(() => gate.promise);
  const second = monitor.run(async () => true);
  assert.equal(monitor.snapshot().queued, 1);
  assert.equal(await monitor.run(() => assert.fail("queue exceeded")), false);
  assert.equal(await first, false);
  assert.equal(await second, false);
  assert.equal(monitor.snapshot().timedOut, 2);
  assert.equal(monitor.snapshot().saturated, 1);
  gate.resolve(true);
  await flush();
  assert.equal(monitor.snapshot().inFlight, 0);
  assert.equal(monitor.snapshot().queued, 0);
  assert.equal(monitor.snapshot().saved, 2);
  assert.deepEqual(codes.sort(), ["saturated", "timedOut", "timedOut"]);
});

test("retention is opt-in and validates an explicitly configured window", () => {
  assert.equal(retentionDays({}), null);
  assert.equal(retentionDays({ PAYTEAM_SECURITY_LOG_RETENTION_DAYS: "90" }), 90);
  for (const value of ["0", "29", "3651", "30.5", "DROP TABLE"]) {
    assert.throws(() => retentionDays({ PAYTEAM_SECURITY_LOG_RETENTION_DAYS: value }), /Invalid security log retention/);
  }
});
