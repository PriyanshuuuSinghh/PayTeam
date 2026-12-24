import assert from "node:assert/strict";
import { test } from "node:test";
import { adminAction, approximateLocation, authenticationEvent, deviceDetails, observedIp, parseLogQuery, riskReason } from "../src/modules/admin/security-logs/securityLogs.utils.js";

test("authentication separates OTP events from terminal outcomes and allowlists failure text", () => {
  assert.equal(authenticationEvent("/login", 200).stage, "otp_request");
  assert.equal(authenticationEvent("/register", 200).stage, "otp_request");
  assert.equal(authenticationEvent("/login/resend-otp", 200).stage, "otp_resend");
  assert.equal(authenticationEvent("/register/resend-otp", 429, "RATE_LIMITED").stage, "otp_resend");
  assert.equal(authenticationEvent("/login", 401, "INVALID_CREDENTIALS").stage, "outcome");
  assert.equal(authenticationEvent("/register/verify-otp", 201).stage, "outcome");
  assert.equal(authenticationEvent("/register/verify-otp", 201).status, "success");
  assert.equal(authenticationEvent("/login/verify-otp", 200).status, "success");
  assert.equal(authenticationEvent("/login", 401, "INVALID_CREDENTIALS").message, "Invalid credentials");
  assert.equal(authenticationEvent("/login", 500, "secret").message, "Authentication failed");
});
test("location is optional, bounded and reduced to approximate precision", () => {
  assert.deepEqual(approximateLocation({ latitude: 22.567891, longitude: 72.923456, accuracy: 30 }), { latitude: 22.57, longitude: 72.92, locationAccuracy: 1000 });
  assert.equal(approximateLocation({ latitude: 91, longitude: 72 }).latitude, null);
  assert.equal(approximateLocation({ latitude: "22", longitude: 72 }).latitude, null);
  assert.equal(approximateLocation(null).longitude, null);
});
test("IP and user-agent metadata are bounded and classified", () => {
  assert.equal(observedIp("::ffff:203.0.113.10"), "203.0.113.10");
  assert.equal(observedIp("2001:db8::1"), "2001:db8::1");
  assert.equal(observedIp("2001:0DB8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(observedIp("203.0.113.1, 203.0.113.2"), null);
  assert.equal(deviceDetails("Mozilla Android Mobile Chrome/120").deviceType, "Mobile");
  assert.equal(deviceDetails("Mozilla Windows Chrome/120 Edg/120").browser, "Edge");
  assert.equal(deviceDetails("").operatingSystem, "Unknown");
});
test("risk rules use observed history, not automatic blocking", () => {
  assert.equal(riskReason({ status: "failed" }, null, 3), null);
  assert.equal(riskReason({ status: "failed", stage: "otp_resend" }, null, 5), null);
  assert.match(riskReason({ status: "failed" }, null, 4), /Repeated failures/);
  const event = { eventType: "login", status: "success", browser: "Chrome", operatingSystem: "Windows", deviceType: "Desktop", latitude: 22, longitude: 72, locationAccuracy: 1000 };
  const previous = { browser: "Edge", operating_system: "Windows", device_type: "Desktop", latitude: 28, longitude: 77, location_accuracy: 1000 };
  assert.equal(riskReason(event, null, 0), null);
  assert.match(riskReason(event, previous, 0), /Browser or device changed; Reported location/);
  assert.equal(riskReason({ ...event, latitude: null, browser: "Edge" }, previous, 0), null);
});
test("admin auditing allows known mutations only", () => {
  assert.equal(adminAction("PATCH", "/api/admin/kyc/20/approve").targetRef, "case:20");
  assert.equal(adminAction("GET", "/api/admin/kyc/20/approve"), null);
  assert.equal(adminAction("POST", "/api/admin/operations/reconciliation/check-status/PG/PT-TEST-001").action, "Check transaction status");
  assert.equal(adminAction("POST", "/api/admin/operations/reconciliation/check-status/PG/PT-TEST-001").targetRef, "request:PT-TEST-001");
  assert.equal(adminAction("POST", "/api/admin/operations/reconciliation/check-status/PG/PT%3ATEST-001").targetRef, "request:PT:TEST-001");
  assert.equal(adminAction("POST", "/api/admin/schemes/pricing/preview"), null);
  assert.equal(adminAction("POST", "/api/auth/admin-account/password/verify").action, "Admin password update");
  assert.equal(adminAction("PUT", "/api/admin/schemes/1/versions/2/services/3/operators/4/pricing").action, "Scheme pricing or service update");
});
test("filters validate dates, IDs, page size and IST boundaries", () => {
  const filters = parseLogQuery({ from: "2025-01-01", to: "2025-01-02", page: "2", pageSize: "25", userId: "12" });
  assert.equal(filters.from, "2024-12-31 18:30:00");
  assert.equal(filters.to, "2025-01-02 18:30:00");
  assert.equal(filters.pageSize, 25);
  assert.throws(() => parseLogQuery({ page: ["1"] }));
  assert.throws(() => parseLogQuery({ userId: "18446744073709551616" }));
  assert.throws(() => parseLogQuery({ from: "2025-02-30", to: "2025-03-01" }));
  assert.throws(() => parseLogQuery({ from: "2025-01-01", to: "2025-04-01" }));
  assert.throws(() => parseLogQuery({ risk: "flagged" }, "admin"));
});

test("reverse geocoding is opt-in, private, and uses only coarse coordinates", async () => {
  const { resolveLocationNames } = await import("../src/modules/admin/security-logs/reverseGeocode.js");
  const location = { latitude: 22.57, longitude: 72.92 };
  const env = { PAYTEAM_GEOCODER_APPROVED: "true", PAYTEAM_GEOCODER_URL: "https://geo.example.test/reverse" };
  let calls = 0;
  const fetchImpl = async url => {
    calls++;
    assert.equal(url.searchParams.get("lat"), "22.57");
    assert.equal(url.searchParams.get("lon"), "72.92");
    assert.equal(url.searchParams.get("zoom"), "10");
    return { ok: true, json: async () => ({ address: { city: "Example City", state: "Example State", country: "Example Country", road: "Not retained" } }) };
  };
  assert.deepEqual(await resolveLocationNames(location, { env: {}, fetchImpl }), {});
  assert.deepEqual(await resolveLocationNames(location, { env: { ...env, PAYTEAM_GEOCODER_URL: "https://nominatim.openstreetmap.org/reverse" }, fetchImpl }), {});
  assert.deepEqual(await resolveLocationNames(location, { env, fetchImpl }), { city: "Example City", state: "Example State", country: "Example Country" });
  assert.equal(calls, 1);
  assert.deepEqual(await resolveLocationNames(location, { env, fetchImpl: async () => { throw new Error("offline"); } }), {});
});

test("OTP stage and admin source filters are separate and validated", () => {
  assert.equal(parseLogQuery({}).stage, "outcome");
  assert.equal(parseLogQuery({ stage: "otp_request" }).stage, "otp_request");
  assert.equal(parseLogQuery({ source: "transaction" }, "admin").source, "transaction");
  assert.throws(() => parseLogQuery({ stage: "otp_resend" }, "admin"), /Invalid admin activity/);
  assert.throws(() => parseLogQuery({ source: "http" }), /Invalid authentication log/);
  assert.throws(() => parseLogQuery({ stage: "other" }), /Invalid log filters/);
});
