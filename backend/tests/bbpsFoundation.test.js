import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBillPaymentRequest,
  createInspayClient,
  normalizeCreditCardOperators,
  normalizeOrderStatus,
} from "../src/modules/payments/credit-card-bill-2/inspay.client.js";
import {
  CACHE_KEY,
  CACHE_TTL_SECONDS,
  createInspayOperatorCatalogue,
} from "../src/modules/payments/credit-card-bill-2/inspayOperators.js";
import {
  assertSufficientCustomerBalance,
  quoteCreditCardBill,
} from "../src/modules/payments/credit-card-bill-2/bbpsPricing.js";

const credentials = { INSPAY_USERNAME: "test-user", INSPAY_TOKEN: "test-token" };
const card = { mobile: "9876543210", card: "0008", opcode: "HDFCPIXEL", orderid: "TEST-1" };
const mixed = [
  { opcode: "1104", operator_name: "Example loan", category: "Loan Repayment" },
  { opcode: "HDFCPIXEL", operator_name: "Example Credit Card", category: "Credit Card", operator_image: "https://inspay.in/img/example.png" },
  { opcode: "HDFC", operator_name: "Example 2 Credit Card", category: " credit card " },
];
const cc = normalizeCreditCardOperators(mixed);
const mockClient = (body, requests = [], env = credentials) =>
  createInspayClient({
    env,
    fetchImpl: async (url, request) => {
      requests.push({ url, request, payload: JSON.parse(request.body) });
      return { ok: true, json: async () => body };
    },
  });

test("only exact normalized Credit Card category is retained", () => {
  assert.deepEqual(cc.map((row) => row.opcode), ["HDFCPIXEL", "HDFC"]);
  assert.ok(cc.every((row) => row.category === "Credit Card"));
  assert.equal(cc[0].operator_image, "https://inspay.in/img/example.png");
});

test("duplicate opcodes and invalid logo schemes are rejected", () => {
  assert.throws(() => normalizeCreditCardOperators([mixed[1], mixed[1]]), /invalid response/);
  assert.throws(() => normalizeCreditCardOperators([{ ...mixed[1], operator_image: "javascript:alert(1)" }]), /invalid response/);
});

test("POST operator list sends only documented credentials and no category parameter", async () => {
  const requests = [];
  const client = mockClient({ status: "Success", operators: mixed }, requests);
  assert.deepEqual(await client.listOperators(), cc);
  assert.equal(requests[0].url, "https://inspay.in/v3/recharge/operator_list");
  assert.equal(requests[0].request.method, "POST");
  assert.equal(requests[0].request.redirect, "error");
  assert.deepEqual(requests[0].payload, { username: "test-user", token: "test-token" });
});

test("missing credentials prevent network access", async () => {
  const requests = [];
  await assert.rejects(mockClient({}, requests, {}).listOperators(), { code: "INSPAY_NOT_CONFIGURED" });
  assert.equal(requests.length, 0);
});

test("provider failure or transport error cannot leak provider details", async () => {
  await assert.rejects(mockClient({ status: "Failure", message: "test-token" }).getBalancePaise(),
    (error) => error.code === "INSPAY_RESPONSE_INVALID" && !error.message.includes("test-token"));
  const client = createInspayClient({ env: credentials, fetchImpl: async () => { throw new Error("test-token"); } });
  await assert.rejects(client.listOperators(), (error) => !error.message.includes("test-token"));
});

test("balance conversion uses integer paise and rejects malformed or negative balances", async () => {
  assert.equal(await mockClient({ status: "Success", balance: 974313.10 }).getBalancePaise(), 97431310n);
  for (const balance of [-1, "1.001", null, "", "1e3"]) {
    await assert.rejects(mockClient({ status: "Success", balance }).getBalancePaise(), { code: "INSPAY_RESPONSE_INVALID" });
  }
});

test("bill fetch sends documented fields and returns only approved fields", async () => {
  const requests = [];
  const client = mockClient({
    status: "Success", fetch_id: "FETCH-1", customerName: "Example Customer",
    billDate: "2026-12-01", billDueDate: "2026-12-20", billAmount: "7475.12",
    minimum_due: "100", token: "should-not-be-returned",
  }, requests);
  assert.deepEqual(await client.fetchBill(card), {
    fetch_id: "FETCH-1", customerName: "Example Customer", billDate: "2026-12-01",
    billDueDate: "2026-12-20", billAmount: "7475.12", minimum_due: "100.00",
  });
  assert.deepEqual(requests[0].payload, { ...card, username: "test-user", token: "test-token" });
  assert.equal(requests[0].url, "https://inspay.in/v4/credit_card/bill_fetch");
  await assert.rejects(client.fetchBill({ ...card, card: "1234567890123456" }), { code: "BBPS_INPUT_INVALID" });
  assert.equal(requests.length, 1);
});

test("payment payload requires PAN at ₹50,000 and preserves leading zero card suffix", () => {
  const data = { ...card, fetch_id: "FETCH-1", amount: "49999.99" };
  assert.deepEqual(buildBillPaymentRequest(data), data);
  assert.throws(() => buildBillPaymentRequest({ ...data, amount: "50000" }), { code: "BBPS_INPUT_INVALID" });
  const withPan = buildBillPaymentRequest({ ...data, amount: "50000", pan: "ABCDE1234F" });
  assert.equal(withPan.amount, "50000.00");
  assert.equal(withPan.card, "0008");
});

test("status succeeds only with matching order, amount and provider references", async () => {
  const body = { status: "Success", orderid: "TEST-1", amount: 10, txid: "TX-1", opid: "OP-1" };
  const requests = [];
  assert.deepEqual(await mockClient(body, requests).getOrderStatus({ orderid: "TEST-1", amountPaise: 1000n }), {
    status: "SUCCESS", providerReference: "TX-1", providerOperatorReference: "OP-1",
  });
  assert.equal(requests[0].url, "https://inspay.in/v3/recharge/status");
  assert.deepEqual(requests[0].payload, { orderid: "TEST-1", username: "test-user", token: "test-token" });
  for (const variant of [
    { ...body, orderid: "OTHER" }, { ...body, amount: 11 }, { ...body, txid: null },
    { status: "Failure", message: "Order ID not found" }, { status: "Pending" },
  ]) assert.deepEqual(normalizeOrderStatus(variant, "TEST-1", 1000n), { status: "UNKNOWN" });
});

test("Redis caches only credit cards for five minutes and coalesces simultaneous requests", async () => {
  let raw = null, calls = 0;
  const redis = {
    get: async (key) => { assert.equal(key, CACHE_KEY); return raw; },
    set: async (key, value, options) => {
      assert.equal(key, CACHE_KEY);
      assert.deepEqual(options, { EX: CACHE_TTL_SECONDS });
      raw = value;
    },
  };
  const catalogue = createInspayOperatorCatalogue({
    client: { listOperators: async () => { calls++; return cc; } },
    getRedisClient: async () => redis,
  });
  const results = await Promise.all(Array.from({ length: 10 }, () => catalogue.list()));
  assert.ok(results.every((result) => result.length === 2));
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(raw), cc);
  results[0].pop();
  assert.equal((await catalogue.list()).length, 2);
  assert.equal(calls, 1);
  assert.equal(await catalogue.requireOperator("HDFC"), "HDFC");
  await assert.rejects(catalogue.requireOperator("1104"), { code: "BBPS_OPERATOR_INVALID" });
  raw = null;
  await catalogue.list();
  assert.equal(calls, 2);
});

test("Redis outage does not cause repeated upstream catalogue requests", async () => {
  let calls = 0;
  const catalogue = createInspayOperatorCatalogue({
    client: { listOperators: async () => { calls++; return cc; } },
    getRedisClient: async () => { throw new Error("Redis down"); },
  });
  await assert.rejects(catalogue.list(), { code: "BBPS_CATALOGUE_UNAVAILABLE" });
  assert.equal(calls, 0);
});

const pricing = (charge) => ({
  charge, cashback: { type: "disabled" }, coinsMultiplier: "0.01",
});
test("existing pricing engine computes percentage charges, provider ₹11.80 and Coins", () => {
  assert.deepEqual(quoteCreditCardBill("10000", pricing({ type: "percentage", value: "1" })), {
    billPaise: "1000000", serviceChargePaise: "10000", customerPayablePaise: "1010000",
    providerFeePaise: "1180", providerRequiredPaise: "1001180", coinsMultiplier: "0.0100",
    coinsEarned: "100.000000",
  });
});

test("flat charge is independent of bill amount and uses paise exactly", () => {
  const query = quoteCreditCardBill("7475.12", pricing({ type: "flat", value: "20.50" }));
  assert.equal(query.customerPayablePaise, "749562");
  assert.equal(query.providerRequiredPaise, "748692");
});

test("customer balance check rejects one paise short without checking provider funds", () => {
  const quote = quoteCreditCardBill("10000", pricing({ type: "flat", value: "100" }));
  assert.doesNotThrow(() => assertSufficientCustomerBalance(quote, 1010000n));
  assert.throws(() => assertSufficientCustomerBalance(quote, 1009999n), { code: "BBPS_INSUFFICIENT_WALLET" });
});

test("BBPS rejects instant settlement, monetary cashback and nonpositive amounts", () => {
  const config = pricing({ type: "flat", value: "100" });
  assert.throws(() => quoteCreditCardBill("10000", { ...config, instantCharge: { type: "flat", value: "1" } }), { code: "BBPS_PRICING_INVALID" });
  assert.throws(() => quoteCreditCardBill("10000", { ...config, cashback: { type: "flat", value: "1" } }), { code: "BBPS_PRICING_INVALID" });
  assert.throws(() => quoteCreditCardBill("0", config));
});

test("a corrupt cache is replaced with a validated credit card catalogue", async () => {
  let raw = "{invalid";
  let calls = 0;
  const catalogue = createInspayOperatorCatalogue({
    keyPrefix: "payteam-development",
    client: { listOperators: async () => { calls++; return mixed; } },
    getRedisClient: async () => ({
      get: async (key) => { assert.equal(key, "payteam-development:" + CACHE_KEY); return raw; },
      set: async (_key, value) => { raw = value; },
    }),
  });
  assert.deepEqual(await catalogue.list(), cc);
  assert.deepEqual(JSON.parse(raw), cc);
  assert.equal(calls, 1);
});

test("a provider catalogue failure is not cached and a later request can recover", async () => {
  let calls = 0, raw = null;
  const catalogue = createInspayOperatorCatalogue({
    client: { listOperators: async () => { calls++; if (calls === 1) throw new Error("Provider unavailable"); return cc; } },
    getRedisClient: async () => ({
      get: async () => raw,
      set: async (_key, value) => { raw = value; },
    }),
  });
  await assert.rejects(catalogue.list(), /Provider unavailable/);
  assert.equal(raw, null);
  assert.deepEqual(await catalogue.list(), cc);
  assert.equal(calls, 2);
});

test("₹1000 bill with 5% scheme charge debits exactly ₹1050, not ₹1061.80", () => {
  const quote = quoteCreditCardBill("1000", pricing({ type: "percentage", value: "5" }));
  assert.equal(quote.billPaise, "100000");
  assert.equal(quote.serviceChargePaise, "5000");
  assert.equal(quote.customerPayablePaise, "105000");
  assert.equal(quote.providerRequiredPaise, "101180");
  assert.doesNotThrow(() => assertSufficientCustomerBalance(quote, 105000n));
  assert.throws(() => assertSufficientCustomerBalance(quote, 104999n), { code: "BBPS_INSUFFICIENT_WALLET" });
});


test("matching terminal failed order is evidence; missing, mismatched and ambiguous failures are not", async () => {
  // Synthetic identifiers and amount; same shape as the confirmed provider response.
  const failure = { status: "Failure", orderid: "TEST-1", txid: "TX-FAILED", amount: 100, opid: "" };
  const expected = { status: "FAILED", orderId: "TEST-1", amountPaise: 10000n, evidenceReference: "TX-FAILED" };
  assert.deepEqual(await mockClient(failure).getOrderStatus({ orderid: "TEST-1", amountPaise: 10000n }), expected);
  assert.deepEqual(normalizeOrderStatus({ ...failure, amount: "100.00" }, "TEST-1", 10000n), expected);
  for (const response of [
    { status: "Failure", message: "Order ID not found" },
    { ...failure, message: "Order ID not found" },
    { ...failure, orderid: "OTHER" },
    { ...failure, amount: 101 },
    { ...failure, txid: "" },
    { ...failure, txid: undefined },
    { ...failure, opid: "OP-1" },
    { ...failure, opid: undefined },
    { ...failure, status: "Pending" },
  ]) assert.deepEqual(normalizeOrderStatus(response, "TEST-1", 10000n), { status: "UNKNOWN" });
});
