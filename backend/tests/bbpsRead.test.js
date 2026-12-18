import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertBbpsCustomer,
  createBbpsService,
} from "../src/modules/payments/credit-card-bill-2/bbps.service.js";
import { requireBbpsPricing } from "../src/modules/payments/credit-card-bill-2/bbpsPricing.js";

const pricing = {
  charge: { type: "percentage", value: "1" },
  cashback: { type: "disabled" },
  commission: { type: "disabled" },
  instantCharge: null,
  coinsMultiplier: "0.5",
};
const input = { opcode: "TEST", mobile: "9999999999", card: "0012" };
const enquiryId = "12345678-1234-4123-8123-123456789abc";

function fixture(options = {}) {
  const calls = [];
  const data = new Map();
  const redis = {
    async set(key, value, flags) {
      calls.push(["redis", key, flags]);
      if (data.has(key) && flags.NX) return null;
      data.set(key, { value, flags });
      return "OK";
    },
  };
  const service = createBbpsService({
    env: {
      BBPS_READ_ENABLED: "true",
      BBPS_FETCH_BINDING_SECRET: "a".repeat(64),
    },
    keyPrefix: "payteam:test",
    requestId: () => enquiryId,
    now: () => 1_000,
    resolvePricing: async (id) => {
      calls.push(["pricing", id]);
      return { schemeId: "3", versionId: "5", operatorId: "6", pricing };
    },
    getRedisClient: async () => redis,
    catalogue: {
      async list() {
        calls.push(["list"]);
        return [{ opcode: "TEST" }];
      },
      async requireOperator(code) {
        calls.push(["operator", code]);
        if (code !== "TEST") throw new Error("Unsupported issuer");
      },
    },
    client: {
      async fetchBill(details) {
        calls.push(["fetch", details]);
        return {
          fetch_id: "provider-secret",
          customerName: "Test Customer",
          billDate: "2026-12-01",
          billDueDate: "2026-12-25",
          billAmount: "10000.00",
          minimum_due: "500.00",
        };
      },
    },
    ...options,
  });
  return { service, calls, data };
}

test("BBPS requires approved customer KYC in every environment", () => {
  assert.doesNotThrow(() =>
    assertBbpsCustomer({ role_id: 2, kyc: { status: "approved" } }),
  );
  for (const profile of [
    null,
    { role_id: 1, kyc: { status: "approved" } },
    { role_id: 2 },
    { role_id: 2, kyc: { status: "pending" } },
  ]) {
    assert.throws(() => assertBbpsCustomer(profile), { statusCode: 403 });
  }
});

test("only the single approved Credit Card pricing operator is accepted", () => {
  assert.equal(
    requireBbpsPricing([{ code: "CREDIT_CARD", approved: true, pricing }])
      .pricing.charge.type,
    "percentage",
  );
  for (const operators of [
    [],
    [{ code: "VISA", approved: true, pricing }],
    [{ code: "CREDIT_CARD", approved: false, pricing }],
    [{ code: "CREDIT_CARD", approved: true, pricing: null }],
    [
      {
        code: "CREDIT_CARD",
        approved: true,
        pricing: { ...pricing, instantCharge: { type: "flat", value: "1" } },
      },
    ],
  ])
    assert.throws(() => requireBbpsPricing(operators));
});

test("disabled service never contacts pricing, Redis or provider", async () => {
  const { service, calls } = fixture({ env: {} });
  await assert.rejects(service.listOperators("10"), {
    code: "BBPS_UNAVAILABLE",
  });
  await assert.rejects(service.fetchBill("10", input), {
    code: "BBPS_UNAVAILABLE",
  });
  assert.deepEqual(calls, []);
});

test("operator request checks the published scheme before catalogue", async () => {
  const { service, calls } = fixture();
  assert.deepEqual(await service.listOperators("10"), {
    operators: [{ opcode: "TEST" }],
  });
  assert.deepEqual(calls, [["pricing", "10"], ["list"]]);
});

test("scheme denial stops all provider calls", async () => {
  const { service, calls } = fixture({
    resolvePricing: async () => {
      throw new Error("Inactive");
    },
  });
  await assert.rejects(service.listOperators("10"), /Inactive/);
  await assert.rejects(service.fetchBill("10", input), /Inactive/);
  assert.deepEqual(calls, []);
});

test("reject malformed or extra payment fields before provider or Redis", async () => {
  const { service, calls } = fixture();
  for (const body of [
    { ...input, amount: "1" },
    { ...input, card: 12 },
    { ...input, mobile: "123" },
    null,
  ])
    await assert.rejects(service.fetchBill("10", body), {
      code: "BBPS_INPUT_INVALID",
    });
  assert.deepEqual(calls, []);
});

test("bill fetch uses server order ID, prices from scheme, stores private owner-bound reference", async () => {
  const { service, calls, data } = fixture();
  const result = await service.fetchBill("10", input);
  assert.deepEqual(result.quote, {
    billAmount: "10000.00",
    serviceCharge: "100.00",
    customerPayable: "10100.00",
    coinsEarned: "5000.000000",
  });
  assert.equal(result.paymentAvailable, false);
  assert.equal(result.enquiryId, enquiryId);
  assert.equal(result.expiresAt, new Date(301_000).toISOString());
  assert.equal(result.bill.minimumDue, "500.00");
  assert.deepEqual(calls.find(([name]) => name === "fetch")[1], {
    ...input,
    orderid: enquiryId,
  });
  const record = data.get(`payteam:test:bbps:enquiry:10:${enquiryId}`);
  assert.equal(record.flags.EX, 300);
  assert.equal(data.get("payteam:test:bbps:fetch-cooldown:10").flags.NX, true);
  const snapshot = JSON.parse(record.value);
  assert.equal(snapshot.ownerId, "10");
  assert.equal(snapshot.fetchId, "provider-secret");
  assert.equal(snapshot.quote.providerRequiredPaise, "1001180");
  assert.match(snapshot.binding, /^[a-f0-9]{64}$/);
  for (const privateValue of [
    input.mobile,
    input.card,
    "provider-secret",
    "providerRequiredPaise",
    "binding",
  ])
    assert.ok(!JSON.stringify(result).includes(privateValue));
  assert.ok(!record.value.includes(input.mobile));
  assert.ok(!("card" in snapshot));
});

test("per-customer cooldown rejects simultaneous requests and does not block other users", async () => {
  const { service, calls } = fixture();
  const results = await Promise.allSettled([
    service.fetchBill("10", input),
    service.fetchBill("10", input),
  ]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(
    results.find((x) => x.status === "rejected").reason.code,
    "BBPS_FETCH_RATE_LIMIT",
  );
  assert.equal(calls.filter(([name]) => name === "fetch").length, 1);
  await service.fetchBill("11", input);
  assert.equal(calls.filter(([name]) => name === "fetch").length, 2);
});

test("missing binding secret or Redis failure prevents bill fetching", async () => {
  const missing = fixture({ env: { BBPS_READ_ENABLED: "true" } });
  await assert.rejects(missing.service.fetchBill("10", input), {
    code: "BBPS_UNAVAILABLE",
  });
  assert.deepEqual(missing.calls, []);
  const failed = fixture({
    getRedisClient: async () => {
      throw new Error("Redis unavailable");
    },
  });
  await assert.rejects(failed.service.fetchBill("10", input), {
    code: "BBPS_UNAVAILABLE",
  });
  assert.deepEqual(failed.calls, [["pricing", "10"]]);
});

test("unsupported issuer never reaches bill fetch", async () => {
  const { service, calls } = fixture();
  await assert.rejects(
    service.fetchBill("10", { ...input, opcode: "MISSING" }),
    /Unsupported issuer/,
  );
  assert.equal(calls.filter(([name]) => name === "fetch").length, 0);
});

test("zero bill has no payable quote and no stored enquiry", async () => {
  const { service, data } = fixture({
    client: {
      fetchBill: async () => ({
        fetch_id: "secret",
        customerName: "Test",
        billDate: "2026-12-01",
        billDueDate: "2026-12-25",
        billAmount: "0.00",
        minimum_due: "0.00",
      }),
    },
  });
  const result = await service.fetchBill("10", input);
  assert.equal(result.quote, null);
  assert.equal(result.enquiryId, null);
  assert.equal(result.paymentAvailable, false);
  assert.equal(data.size, 1);
});

test("failed Redis snapshot never returns an enquiry that cannot be recovered", async () => {
  let writes = 0;
  const { service } = fixture({
    getRedisClient: async () => ({
      async set() {
        if (++writes === 1) return "OK";
        throw new Error("Redis unavailable");
      },
    }),
  });
  await assert.rejects(service.fetchBill("10", input), {
    code: "BBPS_UNAVAILABLE",
  });
});
