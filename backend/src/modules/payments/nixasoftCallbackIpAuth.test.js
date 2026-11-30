import test from "node:test";
import assert from "node:assert/strict";
import {
  createNixasoftCallbackIpAuthenticator,
  parseCallbackIpAllowlist,
  readCallbackIpAuthConfig,
  requireAllCallbackAuthenticators,
} from "./nixasoftCallbackIpAuth.js";
import { createNixasoftCallbackService } from "./nixasoftCallback.service.js";

// Public addresses here are non-provider test fixtures. They are not asserted
// to be NixaSoft addresses and are never written to .env.example.
const env = (overrides = {}) => ({ APP_ENV: "test", ...overrides });
const sandboxEnv = (allowlist, overrides = {}) => env({
  NIXASOFT_CALLBACK_PROFILE: "sandbox",
  NIXASOFT_CALLBACK_IP_ALLOWLIST_SANDBOX: allowlist,
  ...overrides,
});
const confirmedTransaction = { id: "7", callbackAuthConfirmed: true };
const callbackEvent = {
  status: "SUCCESS",
  requestId: "request-12345678",
  orderId: "provider-order-1",
  amount: "108.00",
};

function callbackRepository() {
  const events = [];
  const settlements = [];
  return {
    events,
    settlements,
    async findAddMoneyCallbackContext(requestId) {
      assert.equal(requestId, callbackEvent.requestId);
      return { ...confirmedTransaction, request_id: requestId, gateway_code: "SILVER_PG_5", provider_order_id: callbackEvent.orderId, payable_amount_paise: "10800", status: "PENDING" };
    },
    async recordAddMoneyCallbackEvent(input) { events.push(input); return { duplicate: false }; },
    async processAddMoneyCallbackAtomically(input) {
      settlements.push(input);
      return { duplicate: false, status: "SUCCESS", settled: true, credited: true };
    },
  };
}

test("allowlist parser accepts canonical IPv4, IPv4 CIDR, IPv6 and IPv6 CIDR", () => {
  const entries = parseCallbackIpAllowlist(
    "8.8.8.8, 8.8.4.0/24, 2001:4860:4860::8888, 2606:4700:4700::/48",
    "TEST_ALLOWLIST",
  );
  assert.deepEqual(entries.map((entry) => entry.canonical), [
    "8.8.8.8",
    "8.8.4.0/24",
    "2001:4860:4860::8888",
    "2606:4700:4700::/48",
  ]);
});

test("allowlist parser returns no entries for empty input and rejects unsafe entries", () => {
  assert.deepEqual(parseCallbackIpAllowlist("", "TEST_ALLOWLIST"), []);
  const rejected = [
    "8.8.8.8,,1.1.1.1",
    "not-an-ip",
    "8.8.8.8/33",
    "8.8.8.4/24",
    "8.8.8.8,8.8.8.8",
    "10.0.0.1",
    "127.0.0.1",
    "192.0.2.10",
    "2001:db8::1",
    "0.0.0.0/0",
    "::/0",
    "::ffff:8.8.8.8",
    "fe80::1%eth0",
  ];
  for (const raw of rejected) {
    assert.throws(() => parseCallbackIpAllowlist(raw, "TEST_ALLOWLIST"), { code: "NIXASOFT_CALLBACK_CONFIG_INVALID" }, raw);
  }
});

test("configuration is disabled unless a profile and active allowlist are explicitly provided", () => {
  assert.equal(readCallbackIpAuthConfig(env()).enabled, false);
  assert.equal(readCallbackIpAuthConfig(sandboxEnv("")).enabled, false);
  assert.equal(createNixasoftCallbackIpAuthenticator({ env: env() }), null);
  assert.equal(createNixasoftCallbackIpAuthenticator({ env: sandboxEnv("") }), null);
});

test("configuration rejects ambiguous or production-unsafe profile combinations", () => {
  assert.throws(
    () => readCallbackIpAuthConfig(env({ NIXASOFT_CALLBACK_IP_ALLOWLIST_SANDBOX: "8.8.8.8" })),
    { code: "NIXASOFT_CALLBACK_CONFIG_INVALID" },
  );
  assert.throws(
    () => readCallbackIpAuthConfig(env({ NIXASOFT_CALLBACK_PROFILE: "staging" })),
    { code: "NIXASOFT_CALLBACK_CONFIG_INVALID" },
  );
  assert.throws(
    () => readCallbackIpAuthConfig(env({ APP_ENV: "production", NIXASOFT_CALLBACK_PROFILE: "sandbox", NIXASOFT_CALLBACK_IP_ALLOWLIST_SANDBOX: "8.8.8.8" })),
    { code: "NIXASOFT_CALLBACK_CONFIG_INVALID" },
  );
  assert.throws(
    () => readCallbackIpAuthConfig(sandboxEnv("8.8.8.8", { NIXASOFT_CALLBACK_IP_ALLOWLIST_PRODUCTION: "1.1.1.1" })),
    { code: "NIXASOFT_CALLBACK_CONFIG_INVALID" },
  );
});

test("sandbox and production allowlists are isolated", async () => {
  const sandbox = createNixasoftCallbackIpAuthenticator({ env: sandboxEnv("8.8.8.8") });
  assert.equal(await sandbox({ peerIp: "8.8.8.8", transaction: confirmedTransaction }), true);
  assert.equal(await sandbox({ peerIp: "1.1.1.1", transaction: confirmedTransaction }), false);

  const production = createNixasoftCallbackIpAuthenticator({ env: env({
    NIXASOFT_CALLBACK_PROFILE: "production",
    NIXASOFT_CALLBACK_IP_ALLOWLIST_PRODUCTION: "1.1.1.1",
  }) });
  assert.equal(await production({ peerIp: "1.1.1.1", transaction: confirmedTransaction }), true);
  assert.equal(await production({ peerIp: "8.8.8.8", transaction: confirmedTransaction }), false);
});

test("verifier matches exact IPv4 and IPv4 CIDR only inside the configured range", async () => {
  const authenticate = createNixasoftCallbackIpAuthenticator({ env: sandboxEnv("8.8.8.8,8.8.4.0/24") });
  assert.equal(await authenticate({ peerIp: "8.8.8.8", transaction: confirmedTransaction }), true);
  assert.equal(await authenticate({ peerIp: "8.8.4.9", transaction: confirmedTransaction }), true);
  assert.equal(await authenticate({ peerIp: "8.8.9.9", transaction: confirmedTransaction }), false);
  assert.equal(await authenticate({ peerIp: "1.1.1.1", transaction: confirmedTransaction }), false);
});

test("verifier matches exact IPv6 and IPv6 CIDR only inside the configured range", async () => {
  const authenticate = createNixasoftCallbackIpAuthenticator({ env: sandboxEnv("2001:4860:4860::8888,2606:4700:4700::/48") });
  assert.equal(await authenticate({ peerIp: "2001:4860:4860::8888", transaction: confirmedTransaction }), true);
  assert.equal(await authenticate({ peerIp: "2606:4700:4700::1111", transaction: confirmedTransaction }), true);
  assert.equal(await authenticate({ peerIp: "2606:4700:4701::1", transaction: confirmedTransaction }), false);
});

test("IPv4-mapped socket peers normalize to IPv4 allowlist entries", async () => {
  const authenticate = createNixasoftCallbackIpAuthenticator({ env: sandboxEnv("8.8.8.8") });
  assert.equal(await authenticate({ peerIp: "::ffff:8.8.8.8", transaction: confirmedTransaction }), true);
});

test("forwarded-IP headers cannot spoof the socket peer", async () => {
  const authenticate = createNixasoftCallbackIpAuthenticator({ env: sandboxEnv("8.8.8.8") });
  const spoofedContext = {
    peerIp: "1.1.1.1",
    headers: {
      "x-forwarded-for": "8.8.8.8",
      "x-real-ip": "8.8.8.8",
      forwarded: "for=8.8.8.8",
    },
    transaction: confirmedTransaction,
  };
  assert.equal(await authenticate(spoofedContext), false);
});

test("verifier requires callback_auth_confirmed on the stored gateway", async () => {
  const authenticate = createNixasoftCallbackIpAuthenticator({ env: sandboxEnv("8.8.8.8") });
  assert.equal(await authenticate({ peerIp: "8.8.8.8", transaction: { callbackAuthConfirmed: 0 } }), false);
  assert.equal(await authenticate({ peerIp: "8.8.8.8", transaction: {} }), false);
  assert.equal(await authenticate({ peerIp: "8.8.8.8", transaction: { callbackAuthConfirmed: true } }), true);
});

test("future authenticators can be composed without assuming they exist today", async () => {
  const combined = requireAllCallbackAuthenticators(
    async () => true,
    async ({ peerIp }) => peerIp === "8.8.8.8",
  );
  assert.equal(await combined({ peerIp: "8.8.8.8" }), true);
  assert.equal(await combined({ peerIp: "1.1.1.1" }), false);
  assert.throws(() => requireAllCallbackAuthenticators(null), { code: "NIXASOFT_CALLBACK_CONFIG_INVALID" });
});

test("callback service settles only for an allowed socket peer and records rejected auth otherwise", async () => {
  const authenticate = createNixasoftCallbackIpAuthenticator({ env: sandboxEnv("8.8.8.8") });
  const repo = callbackRepository();
  const service = createNixasoftCallbackService({ repository: repo, authenticateCallback: authenticate });
  const spoofedHeaders = { "x-forwarded-for": "8.8.8.8" };

  await assert.rejects(service.receive(callbackEvent, { peerIp: "1.1.1.1", headers: spoofedHeaders }), {
    code: "PAYMENT_CALLBACK_AUTH_UNAVAILABLE",
  });
  assert.equal(repo.settlements.length, 0);
  assert.equal(repo.events.length, 1);
  assert.equal(repo.events[0].processingStatus, "REJECTED_AUTH");

  const result = await service.receive(callbackEvent, { peerIp: "8.8.8.8" });
  assert.equal(result.settled, true);
  assert.equal(result.credited, true);
  assert.equal(repo.settlements.length, 1);
  assert.equal(repo.events.length, 1);
});

test("callback service fails closed when IP verification is not configured", async () => {
  const repo = callbackRepository();
  const service = createNixasoftCallbackService({
    repository: repo,
    authenticateCallback: createNixasoftCallbackIpAuthenticator({ env: env() }),
  });
  await assert.rejects(service.receive(callbackEvent, { peerIp: "8.8.8.8" }), {
    code: "PAYMENT_CALLBACK_AUTH_UNAVAILABLE",
  });
  assert.equal(repo.settlements.length, 0);
  assert.equal(repo.events[0].processingStatus, "REJECTED_AUTH");
});
