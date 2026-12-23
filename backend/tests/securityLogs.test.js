import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import "../src/modules/auth/setupEnv.js";
import { createSecurityAudit } from "../src/modules/admin/security-logs/securityLogs.middleware.js";
import { listSecurityLogs, writeLoginLog, readSecurityLogHealth } from "../src/modules/admin/security-logs/securityLogs.model.js";
import { parseLogQuery } from "../src/modules/admin/security-logs/securityLogs.utils.js";
import { lookupCity } from "../src/modules/admin/security-logs/reverseGeocode.js";
import { createAuditMonitor } from "../src/modules/admin/security-logs/securityLogs.reliability.js";

function request(path, body, method = "POST", user) {
  const req = { path, body, method, user, ip: "203.0.113.12", get: () => "Mozilla Windows Chrome/120" };
  const res = new EventEmitter();
  res.statusCode = 200;
  res.sent = [];
  res.json = payload => { res.sent.push(payload); return res; };
  return { req, res };
}

const dependencies = { enabled: () => true, accountLookup: async () => null,
  adminLookup: async () => false, registrationMobile: async () => null,
  parseLoginToken: () => null, geocode: async () => ({}), reportFailure: () => assert.fail("Unexpected audit error") };
const flush = () => new Promise(resolve => setImmediate(resolve));

test("offline city lookup accepts saved decimals and leaves uncovered points unnamed", () => {
  for (const [latitude, longitude, city, state] of [
    ["23.02", "72.57", "Ahmedabad", "Gujarat"],
    [22.57, 72.92, "Anand", "Gujarat"],
    [21.17, 72.83, "Surat", "Gujarat"],
    [19.08, 72.88, "Mumbai", "Maharashtra"],
    [18.52, 73.86, "Pune", "Maharashtra"],
    [12.97, 77.59, "Bengaluru", "Karnataka"],
    [28.61, 77.21, "New Delhi", "Delhi"],
  ]) {
    assert.deepEqual(lookupCity({ latitude, longitude }), { city, state, country: "India" });
  }
  for (const [latitude, longitude] of [[null, null], [0, 0], [23, null], ["invalid", "72.57"], [15, 70], [51.51, -0.13]]) {
    assert.equal(lookupCity({ latitude, longitude }), null);
  }
});

test("local login stores the observed IP and offline names without an external request", async () => {
  const inserts = [];
  let requests = 0;
  const db = { execute: async (sql, params) => {
    if (sql.includes("INSERT INTO login_logs")) inserts.push(params);
    return [[]];
  } };
  const middleware = createSecurityAudit({ ...dependencies, loginWriter: event => writeLoginLog(event, db),
    geocode: async () => { requests++; return {}; } });
  for (const status of [200, 401]) {
    const { req, res } = request("/api/auth/login", {
      location: { latitude: 23.021, longitude: 72.572, city: "Ignored", ipAddress: "203.0.113.42" },
    });
    req.ip = "::1";
    middleware(req, res, () => {});
    res.statusCode = status;
    res.json({ success: status === 200 });
    await flush();
  }
  assert.equal(requests, 0);
  assert.deepEqual(inserts.map(params => params[3]), ["otp_request", "outcome"]);
  for (const params of inserts) {
    assert.equal(params[6], "::1");
    assert.deepEqual(params.slice(13, 16), ["Ahmedabad", "Gujarat", "India"]);
  }
});

test("a location miss uses the configured fallback only for outcomes with coordinates", async () => {
  const events = [];
  let requests = 0;
  const middleware = createSecurityAudit({ ...dependencies, loginWriter: async event => events.push(event),
    geocode: async () => { requests++; return { city: "London", state: "England", country: "United Kingdom" }; } });
  const location = { latitude: 51.51, longitude: -0.13 };
  for (const [status, body] of [[200, { location }], [401, {}], [401, { location }]]) {
    const { req, res } = request("/api/auth/login", body);
    middleware(req, res, () => {});
    res.statusCode = status;
    res.json({ success: status === 200 });
    await flush();
  }
  assert.equal(requests, 1);
  assert.deepEqual(events.map(event => event.city), [undefined, undefined, "London"]);
});

test("historical rows keep saved names, hide coordinates and never modify the journal", async () => {
  const point = { latitude: "22.30", longitude: "73.18", ipAddress: "::1" };
  const rows = [
    { ...point, city: null, state: null, country: "India" },
    { ...point, city: "Recorded city", state: null, country: null },
    { ...point, city: "Stored", state: "State", country: "Country" },
    { latitude: null, longitude: null, ipAddress: "::1" },
  ];
  const reads = [];
  const db = { execute: async sql => {
    reads.push(sql);
    return sql.includes("COUNT(*)") ? [[{ total: "4" }]] : [rows];
  } };
  const result = await listSecurityLogs(parseLogQuery({}), "login", db);
  assert.deepEqual(result.rows, [
    { ipAddress: "::1", city: "Vadodara", state: "Gujarat", country: "India" },
    { ipAddress: "::1", city: "Recorded city", state: null, country: null },
    { ipAddress: "::1", city: "Stored", state: "State", country: "Country" },
    { ipAddress: "::1" },
  ]);
  assert.equal(rows[0].city, null);
  assert.equal(reads.length, 2);
  assert.ok(reads.every(sql => sql.startsWith("SELECT ") && !sql.includes("location_accuracy")));
});

test("audit removes location from strict registration body and records OTP issuance separately", async () => {
  const records = [];
  const middleware = createSecurityAudit({ ...dependencies, loginWriter: async event => records.push(event) });
  const { req, res } = request("/api/auth/register", { mobile: "9876543210", password: "never-persist", location: { latitude: 22.56, longitude: 72.92 } });
  middleware(req, res, () => {});
  assert.equal(Object.hasOwn(req.body, "location"), false);
  res.json({ success: true, data: { otpRequired: true } });
  await flush();
  assert.equal(records.length, 1);
  assert.equal(records[0].stage, "otp_request");
  assert.equal(records[0].message, "OTP request accepted");
  assert.doesNotMatch(JSON.stringify(records), /never-persist/);
});

test("successful registration uses confirmed account and failed login stores no credentials", async () => {
  const records = [];
  const middleware = createSecurityAudit({ ...dependencies,
    accountLookup: async ({ userId }) => userId ? { id: userId, mobile: "+919876543210" } : null,
    loginWriter: async event => records.push(event) });
  const first = request("/api/auth/register/verify-otp", { otp: "654987", location: { latitude: 22.567, longitude: 72.923 } });
  middleware(first.req, first.res, () => {});
  first.res.statusCode = 201;
  first.res.json({ success: true, data: { id: 7 } });
  const second = request("/api/auth/login", { identifier: "customer@example.test", password: "secret-password" });
  middleware(second.req, second.res, () => {});
  second.res.statusCode = 401;
  second.res.json({ success: false, code: "INVALID_CREDENTIALS", message: "secret-message" });
  await flush();
  assert.equal(records.length, 2);
  assert.equal(first.res.sent.length, 1);
  assert.equal(second.res.sent.length, 1);
  const success = records.find(event => event.status === "success");
  assert.equal(success.userId, "7");
  assert.equal(success.latitude, 22.57);
  assert.equal(success.mobile, "+919876543210");
  assert.equal(records.find(event => event.status === "failed").message, "Invalid credentials");
  assert.doesNotMatch(JSON.stringify(records), /654987|secret-password|secret-message|customer@example/);
});

test("admin audit requires verified admin and excludes secrets and unlisted operations", async () => {
  const records = [];
  const middleware = createSecurityAudit({ ...dependencies, adminLookup: async id => id === "1", adminWriter: async event => records.push(event) });
  for (const [id, path] of [["1", "/api/admin/kyc/8/approve"], ["2", "/api/admin/kyc/8/approve"], ["1", "/api/admin/unlisted"]]) {
    const { req, res } = request(path, { privateData: "never-persist" }, "PATCH", { id });
    middleware(req, res, () => {});
    res.json({ success: true });
  }
  await flush();
  assert.equal(records.length, 1);
  assert.equal(records[0].actorId, "1");
  assert.equal(records[0].targetRef, "case:8");
  assert.doesNotMatch(JSON.stringify(records), /never-persist/);
});

test("log reads bind search and pagination values; writes bind all event metadata", async () => {
  const calls = [];
  const db = { execute: async (sql, params) => {
    calls.push({ sql, params });
    return sql.includes("COUNT(*)") ? [[{ total: "1", successful: "0", failed: "1", suspicious: "1" }]] : [[]];
  } };
  const query = parseLogQuery({ q: "a%_'", status: "failed", page: "2", pageSize: "25", userId: "7" });
  const result = await listSecurityLogs(query, "login", db);
  assert.deepEqual(result.stats, { total: 1, successful: 0, failed: 1, suspicious: 1 });
  assert.ok(calls.every(call => !call.sql.includes("a%_'")));
  assert.ok(calls[0].params.includes("%a!%!_'%"));
  assert.match(calls[0].sql, /event_stage = \?/);
  assert.deepEqual(calls[1].params.slice(-2), [25, 25]);
  calls.length = 0;
  await writeLoginLog({ userId: null, mobile: null, eventType: "login", status: "failed", message: "Invalid credentials", ipAddress: null, deviceType: "Unknown", browser: "Unknown", operatingSystem: "Unknown", latitude: null, longitude: null, locationAccuracy: null }, db);
  assert.match(calls[0].sql, /INSERT INTO login_logs/);
  assert.equal(calls[0].sql.match(/\?/g).length, calls[0].params.length);
});

test("JSON response waits for audit recording and remains available on audit failure", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const monitor = createAuditMonitor({ report: () => {} });
  const middleware = createSecurityAudit({ ...dependencies, monitor, loginWriter: () => gate });
  const { req, res } = request("/api/auth/login", { email: "customer@example.test" });
  middleware(req, res, () => {});
  res.statusCode = 401;
  const body = { success: false, code: "INVALID_CREDENTIALS" };
  assert.equal(res.json(body), res);
  await flush();
  assert.deepEqual(res.sent, []);
  release();
  await flush();
  assert.deepEqual(res.sent, [body]);
  const failing = createSecurityAudit({ ...dependencies, monitor, loginWriter: async () => { throw new Error("private"); } });
  const next = request("/api/auth/login", {});
  failing(next.req, next.res, () => {});
  next.res.statusCode = 401;
  next.res.json(body);
  await flush();
  assert.deepEqual(next.res.sent, [body]);
  assert.equal(monitor.snapshot().failed, 1);
});

test("resend-only events record failures without counting them as terminal login failures", async () => {
  const records = [];
  const middleware = createSecurityAudit({ ...dependencies, loginWriter: async event => records.push(event) });
  for (const [status, payload] of [[200, { success: true }], [429, { success: false, code: "RATE_LIMITED" }]]) {
    const { req, res } = request("/api/auth/register/resend-otp", { registrationToken: "a".repeat(43) });
    middleware(req, res, () => {});
    res.statusCode = status;
    res.json(payload);
  }
  await flush();
  assert.equal(records.length, 2);
  assert.ok(records.every(record => record.stage === "otp_resend"));
  assert.deepEqual(records.map(record => record.status).sort(), ["failed", "success"]);
  assert.doesNotMatch(JSON.stringify(records), /a{43}/);
});

test("health is read-only and reports retention review without a delete", async () => {
  const calls = [];
  const db = { execute: async sql => { calls.push(sql); return [[{ oldest: "2020-01-01T00:00:00.000Z" }]]; } };
  const health = await readSecurityLogHealth(db, { PAYTEAM_SECURITY_LOG_RETENTION_DAYS: "90" });
  assert.equal(health.storage, "available");
  assert.equal(health.retention.status, "review_required");
  assert.equal(health.retention.days, 90);
  assert.ok(calls.every(sql => sql.startsWith("SELECT")));
  assert.equal((await readSecurityLogHealth(db, {})).retention.status, "unconfigured");
  assert.equal((await readSecurityLogHealth(db, { PAYTEAM_SECURITY_LOG_RETENTION_DAYS: "0" })).retention.status, "invalid_configuration");
});
