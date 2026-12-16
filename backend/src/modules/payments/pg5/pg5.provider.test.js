import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createSilverPg5Provider,
  parseSilverPg5CallbackHint,
} from "./pg5.provider.js";

const env = Object.freeze({
  NIXASOFT_SILVER_PG_5_ENABLED: "true",
  NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-unit-test-token", NIXASOFT_SILVER_PG_5_BASIC_AUTH: "Basic dGVzdDp0ZXN0",
  NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.example/return",
  NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.example",
  NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "synthetic-silver5-service",
});
const order = Object.freeze({
  requestId: "PAYTEAM_TEST_001",
  orderId: "ORDER001",
  amount: "100.00",
});
const input = {
  customer: {
    name: "Test Customer",
    mobile: "9999999999",
    email: "test@example.com",
  },
  amount: order.amount,
  requestId: order.requestId,
};
const success = {
  statuscode: "TXN",
  order_id: order.orderId,
  amount: "100",
  payment_link: "https://checkout.example/pay/1",
};
const statusResponse = {
  ...order,
  service: env.NIXASOFT_SILVER_PG_5_STATUS_SERVICE,
  status: "SUCCESS",
  charges: "2.00",
  settlement_amount: "98.00",
  utr: "TESTUTR",
  mode: "UPI",
  emailId: "test@example.com",
};
function fake(body, { settings = env, httpStatus = 200 } = {}) {
  const calls = [];
  const provider = createSilverPg5Provider({
    env: settings,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(body), { status: httpStatus });
    },
  });
  return { provider, calls };
}
const rejects = (promise, code) => assert.rejects(promise, { code });

test("accepts exactly the documented four-field initiation response, never marks it paid", async () => {
  const { provider, calls } = fake(success);
  assert.deepEqual(await provider.initiate(input), {
    ...order,
    status: "PENDING",
    paymentUrl: success.payment_link,
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/payin/nixa-silver-5",
  );
  assert.equal(calls[0].options.method, "POST");
  assert.equal(
    calls[0].options.headers.apiToken,
    env.NIXASOFT_SILVER_PG_5_API_TOKEN,
  );
  assert.equal(calls[0].options.headers.Authorization, env.NIXASOFT_SILVER_PG_5_BASIC_AUTH);
  assert.equal(calls[0].options.redirect, "error");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    beneficiaryName: input.customer.name,
    mobileNumber: input.customer.mobile,
    emailId: input.customer.email,
    amount: order.amount,
    redirectUrl: `${env.NIXASOFT_ADD_MONEY_REDIRECT_URL}?requestId=${order.requestId}`,
    requestId: order.requestId,
  });
});
test("TXF with empty checkout is initiation failure, not pending or paid", async () => {
  const { provider } = fake({
    ...success,
    statuscode: "TXF",
    payment_link: "",
  });
  assert.deepEqual(await provider.initiate(input), {
    ...order,
    status: "FAILED",
    paymentUrl: null,
  });
});
test("disabled gateway makes no network request", async () => {
  const { provider, calls } = fake(success, {
    settings: { ...env, NIXASOFT_SILVER_PG_5_ENABLED: "false" },
  });
  await rejects(provider.initiate(input), "PG5_DISABLED");
  assert.equal(calls.length, 0);
});
test("missing token or checkout allowlist makes no request", async () => {
  for (const [key, code] of [
    ["NIXASOFT_SILVER_PG_5_API_TOKEN", "PG5_CONFIGURATION_REQUIRED"],
    ["NIXASOFT_CHECKOUT_ALLOWED_HOSTS", "PG5_CHECKOUT_HOST_REQUIRED"],
  ]) {
    const { provider, calls } = fake(success, {
      settings: { ...env, [key]: "" },
    });
    await rejects(provider.initiate(input), code);
    assert.equal(calls.length, 0);
  }
});
test("invalid amounts and customer contact are rejected before fetch", async () => {
  const { provider, calls } = fake(success);
  for (const amount of ["0", "1.001", "1e3", "-1", 100])
    await rejects(
      provider.initiate({ ...input, amount }),
      "PG5_INVALID_AMOUNT",
    );
  await rejects(
    provider.initiate({
      ...input,
      customer: { ...input.customer, email: "bad" },
    }),
    "PG5_INVALID_CUSTOMER",
  );
  assert.equal(calls.length, 0);
});
test("amount and optional echoed request ID mismatches fail closed", async () => {
  await rejects(
    fake({ ...success, amount: "99.99" }).provider.initiate(input),
    "PG5_AMOUNT_MISMATCH",
  );
  await rejects(
    fake({ ...success, requestId: "OTHER_REQUEST" }).provider.initiate(input),
    "PG5_REFERENCE_MISMATCH",
  );
});
test("checkout host must be exact and HTTPS, with no credentials or custom port", async () => {
  for (const [payment_link, code] of [
    ["http://checkout.example/", "PG5_INVALID_CHECKOUT_URL"],
    ["https://checkout.example.evil.test/", "PG5_CHECKOUT_HOST_REJECTED"],
    ["https://user:pass@checkout.example/", "PG5_INVALID_CHECKOUT_URL"],
    ["https://checkout.example:8443/", "PG5_INVALID_CHECKOUT_URL"],
  ]) {
    await rejects(
      fake({ ...success, payment_link }).provider.initiate(input),
      code,
    );
  }
});
test("unknown initiation response, malformed order and contradictory TXF are rejected", async () => {
  await rejects(
    fake({ ...success, statuscode: "OTHER" }).provider.initiate(input),
    "PG5_PROVIDER_OUTCOME_UNKNOWN",
  );
  await rejects(
    fake({ ...success, order_id: "" }).provider.initiate(input),
    "PG5_INVALID_RESPONSE",
  );
  await rejects(
    fake({ ...success, statuscode: "TXF" }).provider.initiate(input),
    "PG5_INVALID_RESPONSE",
  );
});
test("HTTP errors are uncertain, even when body says TXF", async () => {
  const { provider, calls } = fake(
    { ...success, statuscode: "TXF" },
    { httpStatus: 502 },
  );
  await rejects(provider.initiate(input), "PG5_PROVIDER_OUTCOME_UNKNOWN");
  assert.equal(calls.length, 1);
});
test("network failure never automatically retries or leaks provider error contents", async () => {
  let attempts = 0;
  const provider = createSilverPg5Provider({
    env,
    fetchImpl: async () => {
      attempts++;
      throw new Error("sensitive details");
    },
  });
  await assert.rejects(provider.initiate(input), {
    code: "PG5_PROVIDER_OUTCOME_UNKNOWN",
    message: "PG5_PROVIDER_OUTCOME_UNKNOWN",
  });
  assert.equal(attempts, 1);
});
test("status API sends only stored request ID; matches all identifiers and projects safe fields", async () => {
  const { provider, calls } = fake(statusResponse);
  assert.deepEqual(await provider.checkStatus(order), {
    ...order,
    status: "SUCCESS",
    charges: "2.00",
    settlementAmount: "98.00",
    utr: "TESTUTR",
    paymentMode: "UPI",
  });
  assert.equal(
    calls[0].url,
    "https://api.nixasoft.in/api/service/check-status",
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    requestId: order.requestId,
  });
});
test("missing local order ID can be recovered only from matching provider evidence", async () => {
  const { provider, calls } = fake(statusResponse);
  assert.deepEqual(await provider.checkStatus({ ...order, orderId: null }), {
    ...order,
    status: "SUCCESS",
    charges: "2.00",
    settlementAmount: "98.00",
    utr: "TESTUTR",
    paymentMode: "UPI",
  });
  assert.equal(calls.length, 1);
  for (const [patch, code] of [
    [{ requestId: "OTHER_REQUEST" }, "PG5_REFERENCE_MISMATCH"],
    [{ orderId: "" }, "PG5_INVALID_RESPONSE"],
    [{ amount: "101" }, "PG5_AMOUNT_MISMATCH"],
    [{ service: "UPI-Payout" }, "PG5_STATUS_SERVICE_MISMATCH"],
  ]) {
    await rejects(
      fake({ ...statusResponse, ...patch }).provider.checkStatus({
        ...order,
        orderId: null,
      }),
      code,
    );
  }
});
test("provider 404 is not a failed payment and preserves safe HTTP diagnostics", async () => {
  await assert.rejects(
    fake(
      { status: "ERR", message: "Transaction not found" },
      { httpStatus: 404 },
    ).provider.checkStatus({ ...order, orderId: null }),
    { code: "PG5_ORDER_NOT_FOUND", details: { httpStatus: 404 } },
  );
  await assert.rejects(
    fake(
      { status: "ERR", message: "Invalid redirect URL: sensitive details" },
      { httpStatus: 400 },
    ).provider.initiate(input),
    {
      code: "PG5_PROVIDER_OUTCOME_UNKNOWN",
      details: {
        httpStatus: 400,
        providerStatus: "ERR",
        reason: "RETURN_URL_REJECTED",
      },
    },
  );
});
test("pending and failed status remain distinct; existing orders can be checked while initiation disabled", async () => {
  for (const status of ["PENDING", "FAILED"]) {
    const { provider } = fake(
      { ...statusResponse, status },
      { settings: { ...env, NIXASOFT_SILVER_PG_5_ENABLED: "false" } },
    );
    assert.equal((await provider.checkStatus(order)).status, status);
  }
});
test("status service must be configured and match, including excluding payout responses", async () => {
  const { provider, calls } = fake(statusResponse, {
    settings: { ...env, NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "" },
  });
  await rejects(provider.checkStatus(order), "PG5_STATUS_SERVICE_UNCONFIRMED");
  assert.equal(calls.length, 0);
  await rejects(
    fake({ ...statusResponse, service: "UPI-Payout" }).provider.checkStatus(
      order,
    ),
    "PG5_STATUS_SERVICE_MISMATCH",
  );
});
test("status verification rejects mismatches and unknown status codes", async () => {
  for (const [patch, code] of [
    [{ requestId: "OTHER_REQUEST" }, "PG5_REFERENCE_MISMATCH"],
    [{ orderId: "OTHER_ORDER" }, "PG5_REFERENCE_MISMATCH"],
    [{ amount: "101" }, "PG5_AMOUNT_MISMATCH"],
    [{ status: "TXN" }, "PG5_STATUS_UNCONFIRMED"],
  ]) {
    await rejects(
      fake({ ...statusResponse, ...patch }).provider.checkStatus(order),
      code,
    );
  }
});
test("callback is an untrusted hint and never returns verified success or raw customer details", () => {
  const hint = parseSilverPg5CallbackHint({
    ...order,
    amount: 100,
    status: "SUCCESS",
    payment_mode: "UPI",
    mobileNumber: "9999999999",
  });
  assert.deepEqual(hint, { ...order, reportedStatus: "SUCCESS" });
  assert.throws(
    () => parseSilverPg5CallbackHint({ ...order, status: "UNKNOWN" }),
    { code: "PG5_INVALID_CALLBACK_STATUS" },
  );
});

test("explicit development permits HTTP loopback browser redirects only", async () => {
  for (const url of ["http://localhost:5173/", "http://127.0.0.1:5173/"]) {
    const { provider, calls } = fake(success, {
      settings: {
        ...env,
        APP_ENV: "development",
        NODE_ENV: "development",
        NIXASOFT_ADD_MONEY_REDIRECT_URL: url,
      },
    });
    provider.assertReady();
    assert.equal((await provider.initiate(input)).status, "PENDING");
    assert.equal(
      JSON.parse(calls[0].options.body).redirectUrl,
      `${url}?requestId=${order.requestId}`,
    );
  }
});
test("HTTP returns fail closed outside explicit development or outside loopback", async () => {
  for (const [app, node, url] of [
    [undefined, undefined, "http://localhost:5173/"],
    ["production", "production", "http://localhost:5173/"],
    ["development", "production", "http://localhost:5173/"],
    ["test", "test", "http://localhost:5173/"],
    ["development", "development", "http://localhost.evil.test:5173/"],
    ["development", "development", "http://192.168.1.1:5173/"],
    ["development", "development", "http://user:pass@localhost:5173/"],
    ["development", "development", "http://localhost:5173/#fragment"],
  ]) {
    const { provider, calls } = fake(success, {
      settings: {
        ...env,
        APP_ENV: app,
        NODE_ENV: node,
        NIXASOFT_ADD_MONEY_REDIRECT_URL: url,
      },
    });
    assert.throws(() => provider.assertReady(), {
      code: "PG5_RETURN_URL_REQUIRED",
    });
    await rejects(provider.initiate(input), "PG5_RETURN_URL_REQUIRED");
    assert.equal(calls.length, 0);
  }
});
test("development redirect exception does not weaken payment checkout URL checks", async () => {
  const { provider } = fake(
    { ...success, payment_link: "http://localhost:5173/" },
    {
      settings: {
        ...env,
        APP_ENV: "development",
        NODE_ENV: "development",
        NIXASOFT_ADD_MONEY_REDIRECT_URL: "http://localhost:5173/",
        NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "localhost",
      },
    },
  );
  await rejects(provider.initiate(input), "PG5_INVALID_CHECKOUT_URL");
});

test("application-level status rejection remains unresolved even with HTTP 200", async () => {
  await assert.rejects(
    fake({
      statuscode: "ERR",
      message: "Please contact admin for this transaction",
    }).provider.checkStatus(order),
    { code: "PG5_STATUS_LOOKUP_REJECTED" },
  );
});

test("stored checkout links are revalidated against the current exact allowlist", () => {
  const { provider } = fake(success);
  assert.equal(
    provider.validateCheckoutUrl(success.payment_link),
    success.payment_link,
  );
  assert.throws(
    () =>
      provider.validateCheckoutUrl("https://checkout.example.evil.test/pay"),
    { code: "PG5_CHECKOUT_HOST_REJECTED" },
  );
  assert.throws(
    () => provider.validateCheckoutUrl("http://checkout.example/pay"),
    { code: "PG5_INVALID_CHECKOUT_URL" },
  );
});

// PayTeam TXF safe reason regression
test("terminal TXF exposes only a classified IP restriction", async () => {
  const { provider } = fake({
    ...success,
    statuscode: "TXF",
    payment_link: "",
    message: "IP address not whitelisted",
  });
  const result = await provider.initiate(input);
  assert.equal(result.status, "FAILED");
  assert.equal(result.paymentUrl, null);
  assert.equal(result.diagnosticReason, "IP_RESTRICTION");
  assert.equal(Object.hasOwn(result, "message"), false);
});

test("unified PG5 requires Basic auth for initiation and preserves upstream order ID", async () => {
  const missing = fake(success, { settings: { ...env, NIXASOFT_SILVER_PG_5_BASIC_AUTH: "" } });
  await rejects(missing.provider.initiate(input), "PG5_BASIC_AUTH_REQUIRED");
  assert.equal(missing.calls.length, 0);
  const created = await fake({ ...success, gateway_order_id: "synthetic-upstream", requestId: order.requestId }).provider.initiate(input);
  assert.equal(created.gatewayOrderId, "synthetic-upstream");
  const status = fake(statusResponse, { settings: { ...env, NIXASOFT_SILVER_PG_5_BASIC_AUTH: "" } });
  assert.equal((await status.provider.checkStatus(order)).status, "SUCCESS");
  assert.equal(status.calls[0].options.headers.Authorization, undefined);
});
