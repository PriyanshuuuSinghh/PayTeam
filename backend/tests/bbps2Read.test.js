import assert from "node:assert/strict";
import { test } from "node:test";
import { createNixaBbpsClient } from "../src/modules/payments/bbps/nixaBbps.client.js";
import { createBbpsService } from "../src/modules/payments/bbps/bbps.service.js";
import { createInspayOperatorCatalogue } from "../src/modules/payments/bbps/inspayOperators.js";
import { serviceIntegration } from "../src/modules/scheme-management/serviceIntegration.js";

const env = { NIXASOFT_SILVER_PG_1_API_TOKEN: "test-token", BBPS_2_READ_ENABLED: "true", BBPS_FETCH_BINDING_SECRET: "a".repeat(64) };
const input = { mobile: "9999999999", card: "0012", opcode: "AU" };
const bill = { statuscode: "TXN", fetch_id: "provider-ref", customerName: "Test Customer", billDate: "2026-10-18", billDueDate: "2026-11-07", billAmount: "1000", minimum_due: "0", ...input };
const operators = { statuscode: "TXN", data: [{ category: "Credit Card", service_operator: "AU Bank Credit Card", api_operator_code: "AU" }] };
const pricing = { charge: { type: "percentage", value: "5" }, cashback: { type: "disabled" }, commission: { type: "disabled" }, instantCharge: null, coinsMultiplier: "1" };
const json = body => new Response(JSON.stringify(body), { status: 200 });

test("Nixa BBPS reads the documented catalogue and fetch contract", async () => {
  const calls = [];
  const client = createNixaBbpsClient({ env, fetchImpl: async (url, options) => {
    calls.push([url, options]);
    return json(options.method === "GET" ? operators : bill);
  } });
  assert.deepEqual(await client.listOperators(), [{ category: "Credit Card", opcode: "AU", operator_name: "AU Bank Credit Card", operator_image: null }]);
  assert.equal((await client.fetchBill(input)).billAmount, "1000.00");
  assert.equal(calls[0][0], "https://api.nixasoft.in/api/service/bbps-billpay/CREDITCARD");
  assert.equal(calls[0][1].method, "GET");
  assert.equal(calls[0][1].headers.apiToken, "test-token");
  assert.equal(calls[1][0], "https://api.nixasoft.in/api/service/bbps-billpay/fetch-bill");
  assert.deepEqual(JSON.parse(calls[1][1].body), { biller_id: "CREDITCARD", mobile: input.mobile, param1: input.card, param2: input.opcode });
  assert.equal(client.submitBillPayment, undefined);
});

test("Nixa BBPS rejects provider failure, wrong bill identity and malformed money", async () => {
  for (const value of [{ ...bill, statuscode: "ERR" }, { ...bill, card: "0013" }, { ...bill, billAmount: "-1" }, { ...bill, fetch_id: "" }]) {
    const client = createNixaBbpsClient({ env, fetchImpl: async () => json(value) });
    await assert.rejects(client.fetchBill(input), { code: "NIXA_BBPS_RESPONSE_INVALID" });
  }
});

test("BBPS 2 read gate and cache are separate; provider fee and live payment remain unavailable", async () => {
  const data = new Map();
  const redis = { get: async key => data.get(key)?.value ?? null, set: async (key, value, flags) => { data.set(key, { value, flags }); return "OK"; } };
  const client = createNixaBbpsClient({ env, fetchImpl: async (_url, options) => json(options.method === "GET" ? operators : bill) });
  const catalogue = createInspayOperatorCatalogue({ client, getRedisClient: async () => redis, keyPrefix: "test", cacheKey: "bbps:nixa:operators:credit-card" });
  const options = { client, catalogue, env, keyPrefix: "test", getRedisClient: async () => redis, readEnabledKey: "BBPS_2_READ_ENABLED", namespace: "bbps2", providerFee: null, readPolicy: () => { throw new Error("disabled"); }, resolvePricing: async () => ({ schemeId: "1", versionId: "2", operatorId: "3", pricing }), now: () => 1000, requestId: () => "12345678-1234-4123-8123-123456789abc" };
  const disabled = createBbpsService({ ...options, env: { ...env, BBPS_2_READ_ENABLED: "false", BBPS_READ_ENABLED: "true" } });
  await assert.rejects(disabled.listOperators("1"), { code: "BBPS_UNAVAILABLE" });
  const denied = createBbpsService({ ...options, resolvePricing: async () => { throw new Error("scheme denied"); } });
  await assert.rejects(denied.fetchBill("1", input), /scheme denied/);
  assert.equal(data.size, 0);
  const service = createBbpsService(options);
  await service.listOperators("1");
  const result = await service.fetchBill("1", input);
  assert.equal(result.paymentAvailable, false);
  assert.equal(result.quote.customerPayable, "1050.00");
  assert.equal(result.paymentLimits, null);
  assert.equal(JSON.stringify(result).includes("provider-ref"), false);
  const snapshot = data.get("test:bbps2:enquiry:1:" + result.enquiryId);
  assert.equal(snapshot.flags.EX, 300);
  assert.equal(JSON.parse(snapshot.value).quote.providerFeePaise, null);
  assert.ok(data.has("test:bbps:nixa:operators:credit-card"));
  assert.equal(data.has("test:bbps:inspay:operators:credit-card"), false);
  assert.equal(serviceIntegration("BBPS_2", null, env).paymentConfigured, false);
  assert.equal(serviceIntegration("BBPS_2", null, env).fetchStatus, "configured");
});
