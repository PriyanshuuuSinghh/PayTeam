import assert from "node:assert/strict";
import { test } from "node:test";
import crypto from "node:crypto";
import { issuePasswordRecovery, hashRecoveryOtp } from "../src/modules/auth/passwordRecoveryChallenge.js";
import { createMobirouteOtpSender } from "../src/modules/auth/mobirouteLoginSms.js";

const config = { secret: "synthetic-unit-test-secret", resetTokenTtlMinutes: 15 };
const account = { id: 42, status: "active", mobile: "+919876543210", mobile_verified_at: "fixture", token_version: 2 };
const input = { identifier: "user@example.test", type: "email" };
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const options = (overrides) => ({
  config, canDeliver: () => true, findAccount: async () => account,
  createReset: async () => new Date(), sendOtp: async () => {},
  invalidateReset: async () => {}, ...overrides,
});

test("challenge and OTP stay separate; only hashes reach durable storage", async () => {
  let stored, delivered;
  const result = await issuePasswordRecovery(input, options({
    createReset: async (value) => { stored = value; return new Date(); },
    sendOtp: async (value) => { delivered = value; },
  }));
  assert.match(result.resetToken, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(Object.keys(result), ["message", "resetToken"]);
  assert.deepEqual(Object.keys(delivered), ["destination", "type", "otp"]);
  assert.equal(delivered.destination, account.mobile);
  assert.match(delivered.otp, /^\d{6}$/);
  assert.equal(stored.tokenHash, hash(result.resetToken));
  assert.equal(stored.otpHash, hashRecoveryOtp(config.secret, result.resetToken, delivered.otp));
  assert.equal(stored.otpTtlMinutes, 5);
  assert.equal(stored.version, account.token_version);
});

test("unconfigured, nonexistent, unverified, disabled and throttled accounts receive indistinguishable response shapes", async () => {
  const deny = async () => assert.fail("SMS must not be attempted");
  const response = await issuePasswordRecovery(input, options());
  const cases = [
    { canDeliver: () => false, findAccount: deny, createReset: deny },
    { findAccount: async () => null, createReset: deny },
    { findAccount: async () => ({ ...account, mobile_verified_at: null }), createReset: deny },
    { findAccount: async () => ({ ...account, status: "blocked" }), createReset: deny },
    { createReset: async () => null },
  ];
  const tokens = new Set([response.resetToken]);
  for (const overrides of cases) {
    const result = await issuePasswordRecovery(input, options({ sendOtp: deny, ...overrides }));
    assert.equal(result.message, response.message);
    assert.deepEqual(Object.keys(result), Object.keys(response));
    assert.match(result.resetToken, /^[A-Za-z0-9_-]{43}$/);
    tokens.add(result.resetToken);
  }
  assert.equal(tokens.size, cases.length + 1);
});

test("failure never returns stored challenge, even if invalidation also fails", async () => {
  let storedHash;
  const result = await issuePasswordRecovery(input, options({
    createReset: async (stored) => { storedHash = stored.tokenHash; return new Date(); },
    sendOtp: async () => { throw new Error("provider rejected"); },
    invalidateReset: async (value) => { assert.equal(value, storedHash); throw new Error("db unavailable"); },
  }));
  assert.notEqual(hash(result.resetToken), storedHash);
});

test("recovery uses exact shared MobiRoute template and sends only the code", async () => {
  const env = {
    MOBIROUTE_API_URL: "https://sms.example.test/sendsms/bulksms.php",
    MOBIROUTE_USERNAME: "fixture", MOBIROUTE_PASSWORD: "fixture",
    MOBIROUTE_TYPE: "TEXT", MOBIROUTE_SENDER_ID: "SENDER", MOBIROUTE_ENTITY_ID: "entity",
    MOBIROUTE_TEMPLATE_ID: "existing", MOBIROUTE_OTP_TEMPLATE: "Your code is {{OTP}}.",
  };
  let calls = 0;
  const send = createMobirouteOtpSender({ purpose: "recoveryOtp", env, fetchImpl: async (url) => {
    calls++;
    assert.equal(url.searchParams.get("templateId"), "existing");
    assert.equal(url.searchParams.get("message"), "Your code is 012345.");
    return new Response("SUCCESS|fixture-id");
  }});
  await send({ mobile: account.mobile, otp: "012345" });
  assert.equal(calls, 1);
  assert.throws(() => createMobirouteOtpSender({ purpose: "recoveryOtp", env: { ...env, MOBIROUTE_OTP_TEMPLATE: "" } }), /exactly one/);
});
