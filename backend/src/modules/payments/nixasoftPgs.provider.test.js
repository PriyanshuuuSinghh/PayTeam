import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE_URL, PROVIDERS, createNixasoftPgProvider } from "./nixasoftPgs.provider.js";

const payer = { customer_name: "Pay Team", customer_phone: "9876543210", customer_email: "payer@example.com", amount: "10.00", redirect_url: "https://merchant.example/return", requestId: "req-12345678" };
const response = (body, ok = true) => ({ ok, json: async () => body });
const tokenEnv = (pg) => ({ [pg === "PREMIUM_PG_3" ? "NIXASOFT_PREMIUM_PG3_ENABLED" : `NIXASOFT_${pg}_ENABLED`]: "true", [pg === "PREMIUM_PG_3" ? "NIXASOFT_PREMIUM_PG3_API_TOKEN" : `NIXASOFT_${pg}_API_TOKEN`]: "test-token", NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.example" });

test("each confirmed PG sends its exact endpoint and payload field names", async () => {
  for (const [pg, config] of Object.entries(PROVIDERS)) {
    if (!config.suffix) continue;
    let call;
    const provider = createNixasoftPgProvider({ pg, env: tokenEnv(pg), fetchImpl: async (...args) => { call = args; return response({ statuscode: "TXN", order_id: "order-1", gateway_order_id: "gateway-1", requestId: payer.requestId, amount: payer.amount, payment_link: "https://checkout.example/start" }); } });
    const result = await provider.initiate(payer);
    assert.equal(call[0], `${BASE_URL}${config.suffix}`);
    assert.equal(call[1].headers.apiToken, "test-token");
    const sent = JSON.parse(call[1].body);
    assert.deepEqual(Object.keys(sent).sort(), [...config.nameFields, "amount", config.redirectField, "requestId"].sort());
    assert.equal(result.paymentUrl, "https://checkout.example/start");
    assert.equal(result.gatewayOrderId, "gateway-1");
  }
});

test("Silver PG 5 uses its now-confirmed endpoint and exact Silver payload", async () => {
  const pg = "SILVER_PG_5";
  let call;
  const provider = createNixasoftPgProvider({ pg, env: tokenEnv(pg), fetchImpl: async (...args) => { call = args; return response({ statuscode: "TXN", order_id: "order-5", gateway_order_id: "gateway-5", requestId: payer.requestId, amount: payer.amount, payment_link: "https://checkout.example/start" }); } });
  const result = await provider.initiate(payer);
  assert.equal(call[0], `${BASE_URL}nixa-silver-5`);
  assert.deepEqual(Object.keys(JSON.parse(call[1].body)).sort(), ["beneficiaryName", "mobileNumber", "emailId", "amount", "redirectUrl", "requestId"].sort());
  assert.equal(result.orderId, "order-5");
});

test("provider activation and a configured checkout host are required", async () => {
  const provider = createNixasoftPgProvider({ pg: "PREMIUM_PG_3", env: { NIXASOFT_PREMIUM_PG_3_API_TOKEN: "test-token" }, fetchImpl: async () => assert.fail("must not call provider") });
  assert.throws(() => provider.assertReady(), { code: "PROVIDER_DISABLED" });
  const active = createNixasoftPgProvider({ pg: "PREMIUM_PG_3", env: { ...tokenEnv("PREMIUM_PG_3"), NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "" }, fetchImpl: async () => assert.fail("must not call provider") });
  assert.throws(() => active.assertReady(), { code: "PROVIDER_CONFIGURATION_ERROR" });
});

test("initiation response requires TXN, payment_link, HTTPS and an allowlisted host", async () => {
  for (const body of [
    { statuscode: "TXF" },
    { statuscode: "TXN", order_id: "o", payment_url: "https://checkout.example" },
    { statuscode: "TXN", order_id: "o", payment_link: "http://checkout.example" },
    { statuscode: "TXN", order_id: "o", payment_link: "https://evil.example" },
  ]) {
    const provider = createNixasoftPgProvider({ pg: "PREMIUM_PG_3", env: tokenEnv("PREMIUM_PG_3"), fetchImpl: async () => response(body) });
    await assert.rejects(provider.initiate(payer));
  }
});
