import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { test } from "node:test";
import authModel from "../../auth/auth.model.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../../../config/auth.js";
import { errorHandler } from "../../../middlewares/error.middleware.js";
import { createPaymentRouter } from "./payment.routes.js";
import { createSchemeRouter } from "../../schemes/scheme.routes.js";

const ENV_KEYS = ["JWT_SECRET", "JWT_EXPIRES_IN"];

async function withApi({ schemeRepository, paymentRepository, payoutProvider, billProvider }, run) {
  const oldEnv = Object.fromEntries(ENV_KEYS.map((name) => [name, process.env[name]]));
  const oldActive = authModel.isUserActive;
  const oldAdmin = authModel.isAdmin;
  const secret = "route-test-secret-value-0123456789-abcdefghijklmnopqrstuvwxyz";
  Object.assign(process.env, { JWT_SECRET: secret, JWT_EXPIRES_IN: "5m" });
  authModel.isUserActive = async () => true;
  authModel.isAdmin = async (userId) => String(userId) === "1";

  const app = express();
  app.use(express.json());
  app.use("/api/schemes", createSchemeRouter({ repository: schemeRepository }));
  app.use("/api/payments", createPaymentRouter({
    repository: paymentRepository,
    payoutProvider,
    billProvider,
  }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = (userId) => jwt.sign({ ver: 0 }, getAuthConfig().secret, { subject: String(userId), issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: "5m" });
  try {
    await run({ base, token });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    authModel.isUserActive = oldActive;
    authModel.isAdmin = oldAdmin;
    for (const name of ENV_KEYS) {
      if (oldEnv[name] === undefined) delete process.env[name];
      else process.env[name] = oldEnv[name];
    }
  }
}

function bearer(token) { return { Authorization: `Bearer ${token}` }; }

test("scheme routes reject unauthenticated and non-admin writes and scope list/config projections", async () => {
  const calls = [];
  const repository = {
    async listAvailableSchemesForUser(userId) { calls.push(["list-user", userId]); return [{ id: 4, name: "Assigned Scheme", privateRate: "secret" }]; },
    async listAllSchemes() { calls.push(["list-all"]); return [{ id: 4, name: "Assigned Scheme" }]; },
    async findSafeConfigurationForUser(args) { calls.push(["safe-config", args]); return { schemeId: 4, serviceCharge: { type: "flat", value: "1.00" }, instantCharge: null, commissions: [{ hierarchyLevel: 1, type: "flat", value: "88.00" }], otherRate: "secret" }; },
    async createScheme() { calls.push(["create"]); return { id: 5, name: "New" }; },
  };
  await withApi({ schemeRepository: repository }, async ({ base, token }) => {
    const noAuth = await fetch(`${base}/api/schemes`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "New" }) });
    assert.equal(noAuth.status, 401);
    const denied = await fetch(`${base}/api/schemes`, { method: "POST", headers: { ...bearer(token(52)), "Content-Type": "application/json" }, body: JSON.stringify({ name: "New" }) });
    assert.equal(denied.status, 403);
    const deniedAssignment = await fetch(`${base}/api/schemes/4/users/99`, { method: "PUT", headers: bearer(token(52)) });
    assert.equal(deniedAssignment.status, 403);
    assert.equal(calls.length, 0);

    const list = await fetch(`${base}/api/schemes`, { headers: bearer(token(52)) });
    assert.equal(list.status, 200);
    const listJson = await list.json();
    assert.deepEqual(calls[0], ["list-user", 52]);
    assert.equal("privateRate" in listJson.data[0], false);

    const config = await fetch(`${base}/api/schemes/me/services/Diamond%204/operators/UPI`, { headers: bearer(token(52)) });
    assert.equal(config.status, 200);
    const configJson = await config.json();
    assert.equal("commissions" in configJson.data, false);
    assert.equal("otherRate" in configJson.data, false);
    assert.deepEqual(calls.find(([kind]) => kind === "safe-config"), ["safe-config", { userId: 52, serviceCode: "Diamond 4", operator: "UPI" }]);
  });
});

test("scheme admin list and unavailable persistence are protected at the HTTP boundary", async () => {
  await withApi({ schemeRepository: { async listAvailableSchemesForUser() { throw Object.assign(new Error("unavailable"), { statusCode: 503, code: "PAYMENT_CAPABILITY_UNAVAILABLE" }); }, async listAllSchemes() { throw Object.assign(new Error("unavailable"), { statusCode: 503, code: "PAYMENT_CAPABILITY_UNAVAILABLE" }); } } }, async ({ base, token }) => {
    const deniedAdminList = await fetch(`${base}/api/schemes/admin`, { headers: bearer(token(52)) });
    assert.equal(deniedAdminList.status, 403);
    const allowedAdminList = await fetch(`${base}/api/schemes/admin`, { headers: bearer(token(1)) });
    assert.equal(allowedAdminList.status, 503);
    const userList = await fetch(`${base}/api/schemes`, { headers: bearer(token(52)) });
    assert.equal(userList.status, 503);
  });
});

test("payout and bill creation routes return 200 for stored idempotency replays", async () => {
  const payouts = new Map();
  const enquiries = new Map();
  const scopeKey = ({ userId, operation, idempotencyKey }) => `${userId}:${operation}:${idempotencyKey}`;
  let payoutProviderCalls = 0;
  let billProviderCalls = 0;
  const paymentRepository = {
    async findIdempotentPayout(scope) { return payouts.get(scopeKey(scope)) || null; },
    async findBeneficiaryForUser({ userId, beneficiaryId }) { return String(userId) === "52" ? { id: beneficiaryId } : null; },
    async assertPayoutBeneficiaryEligible() {},
    async persistPayout(transaction) {
      const key = scopeKey({ userId: transaction.user_id, operation: transaction.operation, idempotencyKey: transaction.idempotency_key });
      if (payouts.has(key)) return { created: false, transaction: payouts.get(key) };
      const stored = { ...transaction, id: 11 };
      payouts.set(key, stored);
      return { created: true, transaction: stored };
    },
    async updatePayout(requestId, patch) { const stored = [...payouts.values()].find((item) => item.request_id === requestId); Object.assign(stored, patch); return stored; },
    async findIdempotentBillEnquiry(scope) { return enquiries.get(scopeKey(scope)) || null; },
    async persistBillEnquiry(transaction) {
      const key = scopeKey({ userId: transaction.user_id, operation: transaction.operation, idempotencyKey: transaction.idempotency_key });
      if (enquiries.has(key)) return { created: false, enquiry: enquiries.get(key) };
      const stored = { ...transaction, id: 12 };
      enquiries.set(key, stored);
      return { created: true, enquiry: stored };
    },
    async updateBillEnquiry(requestId, patch) { const stored = [...enquiries.values()].find((item) => item.request_id === requestId); Object.assign(stored, patch); return stored; },
  };
  const payoutProvider = { assertConfigured() {}, async initiatePayout() { payoutProviderCalls++; return { status: "PENDING", providerReference: "provider-ref" }; } };
  const billProvider = { assertConfigured() {}, async enquireBill() { billProviderCalls++; return { normalized: true }; } };
  await withApi({ paymentRepository, payoutProvider, billProvider }, async ({ base, token }) => {
    const payoutBody = JSON.stringify({ beneficiaryId: "beneficiary-1", amount: "10.00" });
    const payoutHeaders = { ...bearer(token(52)), "Content-Type": "application/json", "Idempotency-Key": "payout-route-123" };
    const payoutFirst = await fetch(`${base}/api/payments/payouts`, { method: "POST", headers: payoutHeaders, body: payoutBody });
    const payoutReplay = await fetch(`${base}/api/payments/payouts`, { method: "POST", headers: payoutHeaders, body: payoutBody });
    assert.equal(payoutFirst.status, 201);
    assert.equal(payoutReplay.status, 200);
    assert.equal((await payoutReplay.json()).data.replayed, true);
    assert.equal(payoutProviderCalls, 1);

    const billBody = JSON.stringify({ customerReference: "customer-ref" });
    const billHeaders = { ...bearer(token(52)), "Content-Type": "application/json", "Idempotency-Key": "bill-route-123" };
    const billFirst = await fetch(`${base}/api/payments/credit-card-bill-2/enquiries`, { method: "POST", headers: billHeaders, body: billBody });
    const billReplay = await fetch(`${base}/api/payments/credit-card-bill-2/enquiries`, { method: "POST", headers: billHeaders, body: billBody });
    assert.equal(billFirst.status, 201);
    assert.equal(billReplay.status, 200);
    assert.equal((await billReplay.json()).data.replayed, true);
    assert.equal(billProviderCalls, 1);
  });
});

test("status route passes authenticated owner scope and returns not found across users", async () => {
  const queries = [];
  const repository = { async findTransactionForUser(userId, requestId) {
    queries.push([userId, requestId]);
    if (String(userId) !== "52") return null;
    return { id: 4, request_id: requestId, gateway: "PREMIUM_PG_3", amount_paise: "1050", currency: "INR", status: "PENDING", initiation_status_code: "TXN", settlement_status: "UNCONFIRMED", intended_settlement_mode: "T_PLUS_1", created_at: "created", updated_at: "updated", customer_email: "private@example.com", gateway_response: { secret: "private" } };
  } };
  await withApi({ paymentRepository: repository }, async ({ base, token }) => {
    const response = await fetch(`${base}/api/payments/request-123`, { headers: bearer(token(99)) });
    assert.equal(response.status, 404);
    const ownerResponse = await fetch(`${base}/api/payments/request-123`, { headers: bearer(token(52)) });
    assert.equal(ownerResponse.status, 200);
    const body = await ownerResponse.json();
    assert.equal(body.data.status, "PENDING");
    assert.equal(body.data.amount, "10.50");
    assert.equal("customer_email" in body.data, false);
    assert.equal("gateway_response" in body.data, false);
    assert.deepEqual(queries, [["99", "request-123"], ["52", "request-123"]]);
  });
});

test("unconfirmed provider callback transport has no registered route and cannot update payments", async () => {
  let callbackWrites = 0;
  await withApi({ paymentRepository: { async processCallbackAtomically() { callbackWrites++; } } }, async ({ base }) => {
    const response = await fetch(`${base}/api/payments/callbacks/nixasoft-premium-pg-3`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "request-1", orderId: "order-1", amount: "1.00", status: "SUCCESS" }),
    });
    assert.equal(response.status, 404);
    assert.equal(callbackWrites, 0);
  });
});

test("payout and bill routes require authentication and use JWT identity for record ownership", async () => {
  const lookups = [];
  const paymentRepository = {
    async findIdempotentPayout() { return null; },
    async findBeneficiaryForUser(args) { lookups.push(["beneficiary", args.userId]); return null; },
    async findBillEnquiryForUser(args) { lookups.push(["enquiry", args.userId]); return null; },
  };
  await withApi({ paymentRepository, payoutProvider: { assertConfigured() {} } }, async ({ base, token }) => {
    const noAuthPayout = await fetch(`${base}/api/payments/payouts/beneficiaries`);
    assert.equal(noAuthPayout.status, 401);
    const noAuthBill = await fetch(`${base}/api/payments/credit-card-bill-2/enquiries/enquiry-123`);
    assert.equal(noAuthBill.status, 401);

    const payout = await fetch(`${base}/api/payments/payouts`, {
      method: "POST",
      headers: { ...bearer(token(52)), "Content-Type": "application/json", "Idempotency-Key": "payout-route-123" },
      body: JSON.stringify({ beneficiaryId: "beneficiary-1", amount: "10.00", userId: 999, actorId: 999 }),
    });
    assert.equal(payout.status, 404);
    const bill = await fetch(`${base}/api/payments/credit-card-bill-2/enquiries/enquiry-123`, { headers: bearer(token(52)) });
    assert.equal(bill.status, 404);
    assert.deepEqual(lookups, [["beneficiary", "52"], ["enquiry", "52"]]);
  });
});
