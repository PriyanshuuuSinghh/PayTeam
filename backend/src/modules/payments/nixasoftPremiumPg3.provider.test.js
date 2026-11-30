import assert from "node:assert/strict";
import { test } from "node:test";
import { ENDPOINT, createPremiumPg3Provider } from "./nixasoftPremiumPg3.provider.js";

const request = { customer_name: "Test Payer", customer_phone: "+919876543210", customer_email: "payer@example.com", amount: "10.00", redirect_url: "https://merchant.example/return", requestId: "request-1" };
const json = (body, ok = true) => ({ ok, json: async () => body });
const env = { NIXASOFT_PREMIUM_PG3_ENABLED: "true", NIXASOFT_PREMIUM_PG3_API_TOKEN: "test-token", NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.example" };
const accepted = { statuscode: "TXN", order_id: "order-1", gateway_order_id: "gateway-1", requestId: request.requestId, amount: request.amount, payment_link: "https://checkout.example/session" };

test("Premium PG 3 adapter sends the documented request and accepts initiation only", async () => {
  let call;
  const provider = createPremiumPg3Provider({ env, fetchImpl: async (...args) => { call = args; return json(accepted); } });
  assert.equal((await provider.initiate(request)).paymentUrl, "https://checkout.example/session");
  assert.equal(call[0], ENDPOINT);
  assert.equal(call[1].method, "POST");
  assert.equal(call[1].headers.apiToken, "test-token");
  assert.deepEqual(JSON.parse(call[1].body), request);
  assert.equal(call[1].redirect, "error");
});

test("Premium PG 3 adapter fails closed for missing token, rejection and malformed response", async () => {
  const missing = createPremiumPg3Provider({ env: {}, fetchImpl: async () => assert.fail("must not call provider") });
  await assert.rejects(missing.initiate(request), { code: "PROVIDER_DISABLED" });
  for (const body of [
    { ...accepted, statuscode: "TXF" },
    { ...accepted, order_id: "" },
    { ...accepted, payment_link: "http://checkout.example" },
  ]) {
    const provider = createPremiumPg3Provider({ env, fetchImpl: async () => json(body) });
    await assert.rejects(provider.initiate(request));
  }
});

test("Premium PG 3 adapter does not expose network error details", async () => {
  const provider = createPremiumPg3Provider({ env, fetchImpl: async () => { throw new Error("token=secret"); } });
  await assert.rejects(provider.initiate(request), (error) => error.code === "PROVIDER_NETWORK_ERROR" && !error.message.includes("secret"));
});

test("Premium PG 3 adapter classifies timeout without leaking request data", async () => {
  const provider = createPremiumPg3Provider({ env, fetchImpl: async () => { throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); } });
  await assert.rejects(provider.initiate(request), (error) => error.code === "PROVIDER_TIMEOUT" && !error.message.includes(request.customer_phone));
});

test("Premium PG 3 adapter rejects unknown statuses and malformed JSON without assuming provider behavior", async () => {
  const unknown = createPremiumPg3Provider({ env, fetchImpl: async () => json({ ...accepted, statuscode: "MAYBE" }) });
  await assert.rejects(unknown.initiate(request), { code: "PROVIDER_OUTCOME_UNKNOWN" });
  const malformed = createPremiumPg3Provider({ env, fetchImpl: async () => ({ ok: true, json: async () => { throw new Error("bad body"); } }) });
  await assert.rejects(malformed.initiate(request), { code: "PROVIDER_INVALID_RESPONSE" });
});
