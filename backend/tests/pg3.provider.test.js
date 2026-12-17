import { test } from "node:test";
import assert from "node:assert/strict";
import { createSilverPg3Provider, NixaPayinError } from "../src/modules/payments/payin/providers/pg3.provider.js";
import { createSilverPg5Provider } from "../src/modules/payments/payin/providers/pg5.provider.js";

// Synthetic fixtures only; no external network or actual customer data.
const env = Object.freeze({
  NIXASOFT_SILVER_PG_3_ENABLED: "true",
  NIXASOFT_SILVER_PG_3_API_TOKEN: "synthetic-pg3-token",
  NIXASOFT_SILVER_PG_3_CHECKOUT_ALLOWED_HOSTS: "checkout.example",
  NIXASOFT_SILVER_PG_5_ENABLED: "true",
  NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-pg5-token", NIXASOFT_SILVER_PG_5_BASIC_AUTH: "Basic dGVzdDp0ZXN0",
  NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "pg5-checkout.example",
  NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "Silver-5",
  NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.example/invoice",
});
const order = Object.freeze({
  requestId: "SYNTHETIC-ORDER-001",
  orderId: "SYNTHETIC-PROVIDER-001",
  amount: "1000.00",
});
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
  payment_link: "https://checkout.example/pay/1",
};
const pending = {
  ...order,
  service: "Silver-3",
  status: "PENDING",
  charges: "0.00",
  settlement_amount: "1000.00",
  utr: null,
  mode: "",
  bankname: "",
  beneficiaryName: "Synthetic Customer",
  emailId: "test@example.com",
  mobileNumber: "9999999999",
  description: "Payment URL generated",
};
function fake(
  body,
  { settings = env, status = 200, factory = createSilverPg3Provider } = {},
) {
  const calls = [];
  const provider = factory({
    env: settings,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(body), { status });
    },
  });
  return { provider, calls };
}

test("Silver PG3 uses its endpoint, token, camelCase redirect field and pending initiation", async () => {
  const { provider, calls } = fake(initiated);
  provider.assertReady();
  assert.deepEqual(await provider.initiate(input), {
    ...order,
    status: "PENDING",
    paymentUrl: initiated.payment_link,
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/payin/nixa-silver-3",
  );
  assert.equal(
    calls[0].options.headers.apiToken,
    env.NIXASOFT_SILVER_PG_3_API_TOKEN,
  );
  assert.equal(calls[0].options.redirect, "error");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    beneficiaryName: input.customer.name,
    mobileNumber: "9999999999",
    emailId: input.customer.email,
    amount: order.amount,
    redirectUrl: `${env.NIXASOFT_ADD_MONEY_REDIRECT_URL}?requestId=${order.requestId}`,
    requestId: order.requestId,
  });
});

test("Silver PG3 is disabled by default and never falls back to the PG5 token or allowlist", async () => {
  for (const [key, code] of [
    ["NIXASOFT_SILVER_PG_3_ENABLED", "PG3_DISABLED"],
    ["NIXASOFT_SILVER_PG_3_API_TOKEN", "PG3_CONFIGURATION_REQUIRED"],
    [
      "NIXASOFT_SILVER_PG_3_CHECKOUT_ALLOWED_HOSTS",
      "PG3_CHECKOUT_HOST_REQUIRED",
    ],
  ]) {
    const settings = { ...env };
    delete settings[key];
    const { provider, calls } = fake(initiated, { settings });
    assert.throws(() => provider.assertReady(), { code });
    await assert.rejects(provider.initiate(input), { code });
    assert.equal(calls.length, 0);
  }
});

test("Silver PG3 rejects unconfirmed TXF, wrong amount, reference, and checkout field", async () => {
  for (const [patch, code] of [
    [{ statuscode: "TXF", payment_link: "" }, "PG3_PROVIDER_OUTCOME_UNKNOWN"],
    [{ amount: "999.99" }, "PG3_AMOUNT_MISMATCH"],
    [{ requestId: "OTHER-ORDER-001" }, "PG3_REFERENCE_MISMATCH"],
    [
      { payment_link: initiated.payment_link, payment_url: "https://checkout.example/other" },
      "PG3_INVALID_RESPONSE",
    ],
  ]) {
    await assert.rejects(
      fake({ ...initiated, ...patch }).provider.initiate(input),
      { code },
    );
  }
});

test("Silver PG3 uses only its own exact HTTPS checkout allowlist", async () => {
  for (const [payment_link, code] of [
    ["https://pg5-checkout.example/pay", "PG3_CHECKOUT_HOST_REJECTED"],
    ["https://checkout.example.evil.test/pay", "PG3_CHECKOUT_HOST_REJECTED"],
    ["http://checkout.example/pay", "PG3_INVALID_CHECKOUT_URL"],
    ["https://user:pass@checkout.example/pay", "PG3_INVALID_CHECKOUT_URL"],
  ])
    await assert.rejects(
      fake({ ...initiated, payment_link }).provider.initiate(input),
      { code },
    );
});

test("Silver PG3 status sends only the stored reference and strips customer identity fields", async () => {
  const { provider, calls } = fake(pending);
  assert.deepEqual(await provider.checkStatus(order), {
    ...order,
    status: "PENDING",
    charges: "0.00",
    settlementAmount: "1000.00",
    utr: null,
    paymentMode: null,
  });
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/check-status",
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    requestId: order.requestId,
  });
  assert.equal(
    calls[0].options.headers.apiToken,
    env.NIXASOFT_SILVER_PG_3_API_TOKEN,
  );
});

test("Silver PG3 rejects incorrect service, reference, amount and unknown status", async () => {
  for (const [patch, code] of [
    [{ service: "Silver-5" }, "PG3_STATUS_SERVICE_MISMATCH"],
    [{ requestId: "OTHER-ORDER-001" }, "PG3_REFERENCE_MISMATCH"],
    [{ orderId: "OTHER-PROVIDER-001" }, "PG3_REFERENCE_MISMATCH"],
    [{ amount: "999.00" }, "PG3_AMOUNT_MISMATCH"],
    [{ status: "TXN" }, "PG3_STATUS_UNCONFIRMED"],
  ])
    await assert.rejects(
      fake({ ...pending, ...patch }).provider.checkStatus(order),
      { code },
    );
});

test("Silver PG3 allows existing order status lookup when initiation is disabled", async () => {
  const { provider } = fake(pending, {
    settings: { ...env, NIXASOFT_SILVER_PG_3_ENABLED: "false" },
  });
  assert.equal((await provider.checkStatus(order)).status, "PENDING");
});

test("Silver PG3 transport failures are uncertain, never retried, and use safe errors", async () => {
  let attempts = 0;
  const provider = createSilverPg3Provider({
    env,
    fetchImpl: async () => {
      attempts++;
      throw new Error("private transport detail");
    },
  });
  await assert.rejects(
    provider.initiate(input),
    (error) =>
      error instanceof NixaPayinError &&
      error.message === "PG3_PROVIDER_OUTCOME_UNKNOWN",
  );
  assert.equal(attempts, 1);
  await assert.rejects(
    fake(
      { status: "ERR", message: "Transaction not found" },
      { status: 404 },
    ).provider.checkStatus(order),
    { code: "PG3_ORDER_NOT_FOUND" },
  );
});

test("PG3 and PG5 cannot accept one another's checkout or status response", async () => {
  const { provider } = fake(initiated, { factory: createSilverPg5Provider });
  await assert.rejects(provider.initiate(input), {
    code: "PG5_CHECKOUT_HOST_REJECTED",
  });
  await assert.rejects(
    fake(pending, { factory: createSilverPg5Provider }).provider.checkStatus(
      order,
    ),
    { code: "PG5_STATUS_SERVICE_MISMATCH" },
  );
});

test("PG3 uses its own HTTPS return override without changing PG5 development returns", async () => {
  const settings = {
    ...env,
    APP_ENV: "development",
    NODE_ENV: "development",
    NIXASOFT_ADD_MONEY_REDIRECT_URL:
      "http://localhost:5173/user/payments/invoice",
    NIXASOFT_SILVER_PG_3_REDIRECT_URL:
      "https://merchant.example/user/payments/invoice",
  };
  const pg3 = fake(initiated, { settings });
  pg3.provider.assertReady();
  await pg3.provider.initiate(input);
  assert.equal(
    JSON.parse(pg3.calls[0].options.body).redirectUrl,
    settings.NIXASOFT_SILVER_PG_3_REDIRECT_URL +
      "?requestId=" +
      order.requestId,
  );
  const pg5 = fake(
    { ...initiated, payment_link: "https://pg5-checkout.example/pay/1" },
    { settings, factory: createSilverPg5Provider },
  );
  pg5.provider.assertReady();
  await pg5.provider.initiate(input);
  assert.equal(
    JSON.parse(pg5.calls[0].options.body).redirectUrl,
    settings.NIXASOFT_ADD_MONEY_REDIRECT_URL + "?requestId=" + order.requestId,
  );
});

test("PG3 uses the plain loopback return in development and keeps the body reference", async () => {
  const settings = {
    ...env,
    APP_ENV: "development",
    NODE_ENV: "development",
    NIXASOFT_ADD_MONEY_REDIRECT_URL:
      "http://localhost:5173/user/payments/invoice",
  };
  const { provider, calls } = fake(initiated, { settings });
  provider.assertReady();
  assert.deepEqual(await provider.initiate(input), {
    ...order,
    status: "PENDING",
    paymentUrl: initiated.payment_link,
  });
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.redirectUrl, settings.NIXASOFT_ADD_MONEY_REDIRECT_URL);
  assert.equal(Object.hasOwn(body, "redirect_url"), false);
  assert.equal(body.requestId, order.requestId);
});

test("PG3 rejects unsafe HTTP or invalid return URLs before initiation, but existing status remains readable", async () => {
  for (const [appEnv, nodeEnv, override] of [
    ["production", "production", undefined],
    ["development", "production", undefined],
    ["development", "development", "http://merchant.example/invoice"],
    ["development", "development", "http://localhost.evil.test/invoice"],
    ["development", "development", "http://user:pass@localhost:5173/invoice"],
    [
      "development",
      "development",
      "https://user:pass@merchant.example/invoice",
    ],
    ["development", "development", "https://merchant.example/invoice#fragment"],
  ]) {
    const settings = {
      ...env,
      APP_ENV: appEnv,
      NODE_ENV: nodeEnv,
      NIXASOFT_ADD_MONEY_REDIRECT_URL:
        "http://localhost:5173/user/payments/invoice",
      NIXASOFT_SILVER_PG_3_REDIRECT_URL: override,
    };
    const { provider, calls } = fake(pending, { settings });
    assert.throws(() => provider.assertReady(), {
      code: "PG3_RETURN_URL_REQUIRED",
    });
    await assert.rejects(provider.initiate(input), {
      code: "PG3_RETURN_URL_REQUIRED",
    });
    assert.equal(calls.length, 0);
    assert.equal((await provider.checkStatus(order)).status, "PENDING");
    assert.equal(calls.length, 1);
  }
});

test("unified PG3 permits omitted echoed amount and documented payment_url", async () => {
  for (const field of ["payment_link", "payment_url"]) {
    const { provider } = fake({ statuscode: "TXN", order_id: order.orderId, [field]: initiated.payment_link });
    assert.deepEqual(await provider.initiate(input), { ...order, status: "PENDING", paymentUrl: initiated.payment_link });
  }
});
