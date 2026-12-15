import { test } from "node:test";
import assert from "node:assert/strict";
import { createPremiumPg3Provider } from "./premiumPg3.provider.js";

// Synthetic responses test contract enforcement; never a live provider confirmation.
const env = {
  APP_ENV: "development",
  NODE_ENV: "development",
  NIXASOFT_PREMIUM_PG3_ENABLED: "true",
  NIXASOFT_PREMIUM_PG3_API_TOKEN: "synthetic-premium-token",
  NIXASOFT_PREMIUM_PG3_REDIRECT_URL:
    "http://localhost:5173/user/payments/invoice",
  NIXASOFT_PREMIUM_PG3_CHECKOUT_ALLOWED_HOSTS: "cashfree.test",
  NIXASOFT_PREMIUM_PG3_STATUS_SERVICE: "synthetic-premium-service",
  NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "true",
};
const input = {
  customer: {
    name: "Test Customer",
    mobile: "+919999999999",
    email: "test@example.com",
  },
  amount: "1020.00",
  requestId: "SYNTHETIC-PREMIUM-ORDER",
};
const response = {
  statuscode: "TXN",
  order_id: "SYNTHETIC-ORDER",
  payment_url: "https://cashfree.test/checkout",
};
const order = {
  requestId: input.requestId,
  orderId: response.order_id,
  amount: input.amount,
};
const status = {
  ...order,
  status: "PENDING",
  service: env.NIXASOFT_PREMIUM_PG3_STATUS_SERVICE,
  charges: "0.00",
  settlement_amount: "1020.00",
  utr: null,
  mode: "",
};
function fixture(settings = env, body = response) {
  const calls = [];
  const provider = createPremiumPg3Provider({
    env: settings,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(body), { status: 200 });
    },
  });
  return { provider, calls };
}
test("documented Premium request and initiation without echoed amount remain PENDING", async () => {
  const { provider, calls } = fixture();
  assert.deepEqual(await provider.initiate(input), {
    ...order,
    status: "PENDING",
    paymentUrl: response.payment_url,
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/payin/premium-pg-3",
  );
  assert.equal(
    calls[0].options.headers.apiToken,
    env.NIXASOFT_PREMIUM_PG3_API_TOKEN,
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    customer_name: "Test Customer",
    customer_phone: "9999999999",
    customer_email: "test@example.com",
    amount: input.amount,
    redirect_url: env.NIXASOFT_PREMIUM_PG3_REDIRECT_URL,
    requestId: input.requestId,
  });
});
test("Premium blocks missing independent credentials, disabled or unconfirmed configuration", async () => {
  for (const patch of [
    { NIXASOFT_PREMIUM_PG3_ENABLED: "false" },
    {
      NIXASOFT_PREMIUM_PG3_API_TOKEN: "",
      NIXASOFT_SILVER_PG_2_API_TOKEN: "other-token",
    },
    { NIXASOFT_PREMIUM_PG3_STATUS_SERVICE: "" },
    { NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "false" },
    {
      NIXASOFT_PREMIUM_PG3_REDIRECT_URL: "",
      NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/invoice",
    },
  ]) {
    const { provider, calls } = fixture({ ...env, ...patch });
    await assert.rejects(provider.initiate(input));
    assert.equal(calls.length, 0);
  }
});
test("rejects contradictory amount/reference, unsafe host, wrong link field and unknown outcomes", async () => {
  for (const [body, code] of [
    [{ ...response, amount: "1021.00" }, "AMOUNT_MISMATCH"],
    [{ ...response, requestId: "OTHER" }, "REFERENCE_MISMATCH"],
    [
      { ...response, payment_url: "https://cashfree.test.evil.test/" },
      "CHECKOUT_HOST_REJECTED",
    ],
    [
      {
        ...response,
        payment_url: undefined,
        payment_link: response.payment_url,
      },
      "INVALID_RESPONSE",
    ],
    [{ statuscode: "TXF" }, "PROVIDER_OUTCOME_UNKNOWN"],
    [{ ...response, amount: null }, "INVALID_AMOUNT"],
  ]) {
    const { provider, calls } = fixture(env, body);
    await assert.rejects(provider.initiate(input), {
      code: "PREMIUM_PG3_" + code,
    });
    assert.equal(calls.length, 1);
  }
});
test("independent status evidence must match reference, order, amount and configured service", async () => {
  const { provider, calls } = fixture(
    { ...env, NIXASOFT_PREMIUM_PG3_ENABLED: "false" },
    status,
  );
  const pending = await provider.checkStatus(order);
  assert.equal(pending.status, "PENDING");
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/check-status",
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    requestId: order.requestId,
  });
  for (const patch of [
    { service: "Silver-3" },
    { orderId: "OTHER" },
    { requestId: "OTHER" },
    { amount: "1021.00" },
    { status: "TXN" },
  ])
    await assert.rejects(
      fixture(env, { ...status, ...patch }).provider.checkStatus(order),
    );
  await assert.rejects(
    fixture(
      { ...env, NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "false" },
      status,
    ).provider.checkStatus(order),
    { code: "PREMIUM_PG3_SETTLEMENT_UNCONFIRMED" },
  );
});
test("production never accepts HTTP return URLs", () => {
  assert.throws(
    () =>
      fixture({
        ...env,
        APP_ENV: "production",
        NODE_ENV: "production",
      }).provider.assertReady(),
    { code: "PREMIUM_PG3_RETURN_URL_REQUIRED" },
  );
});

test("explicit development checkout generates a link without status configuration, but cannot verify funds", async () => {
  const settings = {
    ...env,
    NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "false",
    NIXASOFT_PREMIUM_PG3_STATUS_SERVICE: "",
    PAYTEAM_PREMIUM_PG3_CHECKOUT_METHODS_CONFIRMED: "false",
    PAYTEAM_PREMIUM_PG3_UNIFORM_OPERATOR_CODES: "",
    PAYTEAM_PREMIUM_PG3_PROVIDER_MODE_MAP: "{}",
  };
  const { provider, calls } = fixture(settings);
  assert.equal(provider.canVerify(), false);
  assert.deepEqual(await provider.initiate(input), {
    ...order,
    status: "PENDING",
    paymentUrl: response.payment_url,
  });
  await assert.rejects(provider.checkStatus(order), {
    code: "PREMIUM_PG3_SETTLEMENT_UNCONFIRMED",
  });
  assert.equal(calls.length, 1);
  for (const patch of [
    { APP_ENV: "production", NODE_ENV: "production" },
    { NIXASOFT_PREMIUM_PG3_ENABLED: "false" },
    { NIXASOFT_PREMIUM_PG3_API_TOKEN: "" },
    { PAYTEAM_PREMIUM_PG3_PROVIDER_MODE_MAP: '{"UPI":"UPI"}' },
  ]) {
    const rejected = fixture({ ...settings, ...patch });
    await assert.rejects(rejected.provider.initiate(input));
    assert.equal(rejected.calls.length, 0);
  }
});
