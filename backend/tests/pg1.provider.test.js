import { test } from "node:test";
import assert from "node:assert/strict";
import { createSilverPg1Provider } from "../src/modules/payments/payin/providers/pg1.provider.js";
const env = {
  NIXASOFT_SILVER_PG_1_ENABLED: "true",
  NIXASOFT_SILVER_PG_1_API_TOKEN: "synthetic-pg1-token",
  NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS: "nexaeducation.in",
  NIXASOFT_SILVER_PG_1_STATUS_SERVICE: "synthetic-status-service",
  NIXASOFT_SILVER_PG_1_REDIRECT_URL:
    "https://merchant.test/user/payments/invoice",
};
const order = {
  requestId: "synthetic-reference-1",
  orderId: "synthetic-order",
  amount: "1000.00",
};
const input = {
  customer: {
    name: "Test Customer",
    mobile: "+919999999999",
    email: "test@example.com",
  },
  amount: "1000",
  requestId: order.requestId,
};
const initiated = {
  statuscode: "TXN",
  order_id: order.orderId,
  amount: "1000",
  payment_link:
    "https://nexaeducation.in/razorpay-sample-project/pay.php?order_id=synthetic",
};
const pending = {
  ...order,
  service: env.NIXASOFT_SILVER_PG_1_STATUS_SERVICE,
  status: "PENDING",
  mode: "",
  charges: "0",
  settlement_amount: "1000",
};
function fake(body, settings = env) {
  const calls = [];
  const provider = createSilverPg1Provider({
    env: settings,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(body));
    },
  });
  return { provider, calls };
}
test("PG1 observed contract uses camelCase redirect and exact host, TXN is pending", async () => {
  const { provider, calls } = fake(initiated);
  provider.assertReady();
  assert.deepEqual(await provider.initiate(input), {
    ...order,
    status: "PENDING",
    paymentUrl: initiated.payment_link,
  });
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/payin/nixa-silver-1",
  );
  assert.equal(
    calls[0].options.headers.apiToken,
    env.NIXASOFT_SILVER_PG_1_API_TOKEN,
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    beneficiaryName: "Test Customer",
    mobileNumber: "9999999999",
    emailId: "test@example.com",
    amount: "1000.00",
    redirectUrl: env.NIXASOFT_SILVER_PG_1_REDIRECT_URL,
    surl: env.NIXASOFT_SILVER_PG_1_REDIRECT_URL,
    furl: env.NIXASOFT_SILVER_PG_1_REDIRECT_URL,
    requestId: order.requestId,
  });
});
test("PG1 checks independently with only the stored reference, even when disabled", async () => {
  const { provider, calls } = fake(pending, {
    ...env,
    NIXASOFT_SILVER_PG_1_ENABLED: "false",
  });
  assert.equal((await provider.checkStatus(order)).status, "PENDING");
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/check-status",
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    requestId: order.requestId,
  });
});
test("PG1 rejects wrong amount, reference, host, unknown TXF and wrong status service", async () => {
  for (const [patch, code] of [
    [{ amount: "999" }, "PG1_AMOUNT_MISMATCH"],
    [{ requestId: "another-reference" }, "PG1_REFERENCE_MISMATCH"],
    [
      { payment_link: "https://nexaeducation.in.evil.test/pay" },
      "PG1_CHECKOUT_HOST_REJECTED",
    ],
    [{ statuscode: "TXF" }, "PG1_PROVIDER_OUTCOME_UNKNOWN"],
  ])
    await assert.rejects(
      fake({ ...initiated, ...patch }).provider.initiate(input),
      { code },
    );
  await assert.rejects(
    fake({ ...pending, service: "wrong-service" }).provider.checkStatus(order),
    { code: "PG1_STATUS_SERVICE_MISMATCH" },
  );
});
test("PG1 readiness and direct initiation both require verification configuration", async () => {
  for (const key of [
    "NIXASOFT_SILVER_PG_1_API_TOKEN",
    "NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS",
    "NIXASOFT_SILVER_PG_1_STATUS_SERVICE",
    "NIXASOFT_SILVER_PG_1_ENABLED",
  ]) {
    const { provider, calls } = fake(initiated, { ...env, [key]: "" });
    assert.throws(() => provider.assertReady());
    await assert.rejects(provider.initiate(input));
    assert.equal(calls.length, 0);
  }
});

test("PG1 provider rejection exposes safe amount diagnostic without raw response or credentials", async () => {
  const { provider } = fake({
    statuscode: "TXF",
    message: "The amount field must be at least 1000.",
  });
  await assert.rejects(provider.initiate(input), (error) => {
    assert.equal(error.code, "PG1_PROVIDER_OUTCOME_UNKNOWN");
    assert.equal(error.details.reason, "AMOUNT_REJECTED");
    assert.equal(error.details.minimumAmount, "1000");
    assert.equal(error.details.providerStatus, "TXF");
    assert.equal(Object.hasOwn(error.details, "message"), false);
    return true;
  });
});


test("worker status readiness does not require initiation configuration", async () => {
  const { provider, calls } = fake(pending, {
    ...env,
    NIXASOFT_SILVER_PG_1_ENABLED: "false",
    NIXASOFT_SILVER_PG_1_REDIRECT_URL: "",
    NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS: "",
  });
  assert.equal(provider.statusConfigured(), true);
  assert.equal(calls.length, 0);
  assert.throws(() => provider.assertReady());
  assert.equal((await provider.checkStatus(order)).status, "PENDING");
  for (const key of ["NIXASOFT_SILVER_PG_1_API_TOKEN", "NIXASOFT_SILVER_PG_1_STATUS_SERVICE", "NIXASOFT_TIMEOUT_MS"]) {
    const settings = { ...env, [key]: key === "NIXASOFT_TIMEOUT_MS" ? "invalid" : "" };
    const missing = fake(pending, settings);
    assert.equal(missing.provider.statusConfigured(), false);
    assert.equal(missing.calls.length, 0);
  }
});
