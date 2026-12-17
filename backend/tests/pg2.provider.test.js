import { test } from "node:test";
import assert from "node:assert/strict";
import { createSilverPg2Provider } from "../src/modules/payments/payin/providers/pg2.provider.js";

// Synthetic data; all provider calls are intercepted, not sent to NIXA.
const env = {
  APP_ENV: "development",
  NODE_ENV: "development",
  NIXASOFT_SILVER_PG_2_ENABLED: "true",
  NIXASOFT_SILVER_PG_2_API_TOKEN: "synthetic-pg2-token",
  NIXASOFT_SILVER_PG_2_CHECKOUT_ALLOWED_HOSTS: "coastlinknx.in",
  // Exact label observed for an order initiated using nixa-silver-2.
  NIXASOFT_SILVER_PG_2_STATUS_SERVICE: "Silver-3",
  NIXASOFT_ADD_MONEY_REDIRECT_URL:
    "http://localhost:5173/user/payments/invoice",
};
const input = {
  customer: {
    name: "Test Customer",
    mobile: "+919999999999",
    email: "test@example.com",
  },
  amount: "1020.00",
  requestId: "SYNTHETIC-PG2-ORDER",
};
const response = {
  statuscode: "TXN",
  order_id: "SYNTHETIC-PROVIDER-ORDER",
  amount: "1020.00",
  payment_link:
    "https://coastlinknx.in/razorpay-sample-project/pay.php?order_id=synthetic",
};
function fixture(settings = env, body = response, status = 200) {
  const calls = [];
  const provider = createSilverPg2Provider({
    env: settings,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(body), { status });
    },
  });
  return { provider, calls };
}
test("PG2 sends the observed Silver 2 endpoint and exact snake-case request; TXN is pending", async () => {
  const { provider, calls } = fixture();
  provider.assertReady();
  const result = await provider.initiate(input);
  assert.deepEqual(result, {
    requestId: input.requestId,
    orderId: response.order_id,
    amount: input.amount,
    status: "PENDING",
    paymentUrl: response.payment_link,
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/payin/nixa-silver-2",
  );
  assert.equal(
    calls[0].options.headers.apiToken,
    env.NIXASOFT_SILVER_PG_2_API_TOKEN,
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    beneficiaryName: "Test Customer",
    mobileNumber: "9999999999",
    emailId: "test@example.com",
    amount: input.amount,
    redirect_url: env.NIXASOFT_ADD_MONEY_REDIRECT_URL,
    requestId: input.requestId,
  });
});
test("PG2 cannot borrow PG3 or PG5 credentials and requires explicit status service", () => {
  const { provider } = fixture({
    ...env,
    NIXASOFT_SILVER_PG_2_API_TOKEN: "",
    NIXASOFT_SILVER_PG_3_API_TOKEN: "synthetic-pg3-token",
    NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-pg5-token", NIXASOFT_SILVER_PG_5_BASIC_AUTH: "Basic dGVzdDp0ZXN0",
  });
  assert.throws(() => provider.assertReady(), {
    code: "PG2_CONFIGURATION_REQUIRED",
  });
  assert.throws(
    () =>
      fixture({
        ...env,
        NIXASOFT_SILVER_PG_2_STATUS_SERVICE: "",
      }).provider.assertReady(),
    { code: "PG2_STATUS_SERVICE_UNCONFIRMED" },
  );
});
test("PG2 refuses unsafe checkout hosts and unknown outcomes without retrying", async () => {
  for (const [body, code] of [
    [
      { ...response, payment_link: "https://coastlinknx.in.evil.test/pay" },
      "PG2_CHECKOUT_HOST_REJECTED",
    ],
    [{ ...response, amount: "1021.00" }, "PG2_AMOUNT_MISMATCH"],
    [
      { statuscode: "ERR", message: "Synthetic rejection" },
      "PG2_PROVIDER_OUTCOME_UNKNOWN",
    ],
  ]) {
    const { provider, calls } = fixture(env, body);
    await assert.rejects(provider.initiate(input), { code });
    assert.equal(calls.length, 1);
  }
});
test("PG2 refuses HTTP return in production and accepts configured HTTPS unchanged", async () => {
  const production = { ...env, APP_ENV: "production", NODE_ENV: "production" };
  assert.throws(() => fixture(production).provider.assertReady(), {
    code: "PG2_RETURN_URL_REQUIRED",
  });
  const settings = {
    ...production,
    NIXASOFT_SILVER_PG_2_REDIRECT_URL: "https://merchant.test/invoice",
  };
  const { provider, calls } = fixture(settings);
  provider.assertReady();
  await provider.initiate(input);
  assert.equal(
    JSON.parse(calls[0].options.body).redirect_url,
    settings.NIXASOFT_SILVER_PG_2_REDIRECT_URL,
  );
});

test("PG2 verifies the observed Check Status contract without treating pending funds as paid", async () => {
  const order = {
    requestId: input.requestId,
    orderId: response.order_id,
    amount: input.amount,
  };
  const pending = {
    ...order,
    status: "PENDING",
    service: "Silver-3",
    charges: "0.00",
    settlement_amount: "1020.00",
    utr: null,
    mode: "",
    bankname: "",
    description: "Payment URL generated",
  };
  const { provider, calls } = fixture(env, pending);
  assert.deepEqual(await provider.checkStatus(order), {
    ...order,
    status: "PENDING",
    charges: "0.00",
    settlementAmount: "1020.00",
    utr: null,
    paymentMode: null,
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/check-status",
  );
  assert.equal(
    calls[0].options.headers.apiToken,
    env.NIXASOFT_SILVER_PG_2_API_TOKEN,
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    requestId: order.requestId,
  });
  for (const [patch, code] of [
    [{ service: "Silver-2" }, "PG2_STATUS_SERVICE_MISMATCH"],
    [{ orderId: "OTHER-ORDER" }, "PG2_REFERENCE_MISMATCH"],
    [{ requestId: "OTHER-REFERENCE" }, "PG2_REFERENCE_MISMATCH"],
    [{ amount: "1021.00" }, "PG2_AMOUNT_MISMATCH"],
  ])
    await assert.rejects(
      fixture(env, { ...pending, ...patch }).provider.checkStatus(order),
      { code },
    );
});
