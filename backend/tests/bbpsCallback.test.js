import "../src/modules/auth/setupEnv.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import { createBbpsCallbackRouter } from "../src/modules/payments/credit-card-bill-2/bbpsCallback.routes.js";
import { createInspayClient } from "../src/modules/payments/credit-card-bill-2/inspay.client.js";
import { createCallbackThrottle } from "../src/modules/payments/shared/callbackThrottle.js";

const orderid = "01234567-89ab-4cde-8012-3456789abcde";
const query = new URLSearchParams({
  orderid,
  status: "Success",
  amount: "10",
  dr_amount: "21.80",
  mobile: "9999999999",
  opid: "unsigned-ref",
  utr: "unsigned-utr",
}).toString();
const success = {
  status: "Success",
  orderid,
  amount: "10.00",
  txid: "verified-tx",
  opid: "verified-op",
};

async function fixture(
  t,
  {
    claim = async () => true,
    response = () => success,
    throttle = async () => {},
  } = {},
) {
  const env = {
    APP_ENV: "development",
    BBPS_CALLBACK_ENABLED: "true",
    BBPS_STATUS_ENABLED: "true",
    INSPAY_USERNAME: "fixture",
    INSPAY_TOKEN: "fixture",
  };
  const calls = { claims: [], requests: [], settlements: [] };
  const client = createInspayClient({
    env,
    async fetchImpl(url, options) {
      calls.requests.push([url, options.method, JSON.parse(options.body)]);
      return { ok: true, json: response };
    },
  });
  const repository = {
    async claimStatus(...args) {
      calls.claims.push(args);
      return claim(...args);
    },
    async settleSuccess(...args) {
      calls.settlements.push(args);
    },
  };
  const app = express();
  const path = "/api/payments/callbacks";
  app.use(
    path,
    createBbpsCallbackRouter({ env, client, repository, throttle }),
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = "http://127.0.0.1:" + server.address().port + path + "/inspay?";
  async function send(params = query, status = 200, method = "GET") {
    const res = await fetch(url + params, { method });
    const body = await res.text();
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "no-store");
    if (status === 200) assert.equal(body, "OK");
    assert.doesNotMatch(body, /9999999999|unsigned|fixture|01234567|private/);
  }
  return { env, calls, send };
}

test("both notifications rely exclusively on authenticated Order Status for settlement", async (t) => {
  const { calls, send } = await fixture(t);
  await send(query.replace("Success", "Failure").replace(/&opid=.*/, ""));
  assert.deepEqual(calls.claims, [[orderid, 1000n]]);
  assert.deepEqual(calls.requests, [
    [
      "https://inspay.in/v3/recharge/status",
      "POST",
      { orderid, username: "fixture", token: "fixture" },
    ],
  ]);
  assert.deepEqual(calls.settlements, [
    [
      orderid,
      {
        status: "SUCCESS",
        providerReference: "verified-tx",
        providerOperatorReference: "verified-op",
      },
    ],
  ]);
});

test("unsigned success cannot settle a pending, failed, mismatched or unavailable status", async (t) => {
  let result;
  const { calls, send } = await fixture(t, {
    response() {
      if (!result) throw Error("private upstream error");
      return result;
    },
  });
  for (result of [
    { status: "Failure" },
    { status: "Pending" },
    { ...success, amount: "10.01" },
    { ...success, orderid: "different" },
    { ...success, txid: "" },
    null,
  ])
    await send();
  assert.equal(calls.requests.length, 6);
  assert.deepEqual(calls.settlements, []);
});

test(
  "duplicates and nonmatching orders get the same ACK before upstream completion",
  { timeout: 5000 },
  async (t) => {
    let release;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    t.after(() => release(null));
    let claimed = false;
    const { calls, send } = await fixture(t, {
      claim(id, paise) {
        if (id !== orderid || paise !== 1000n || claimed) return false;
        return (claimed = true);
      },
      response: () => pending,
    });
    await Promise.all([
      send(),
      send(),
      send(query.replace(orderid, "9999")),
      send(query.replace("amount=10", "amount=10.01")),
    ]);
    assert.equal(calls.requests.length, 1);
    assert.deepEqual(calls.settlements, []);
    release(success);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.settlements.length, 1);
  },
);

test("malformed, duplicate and unsupported inputs cannot claim a check", async (t) => {
  const { calls, send } = await fixture(t);
  for (const bad of [
    "",
    query + "&%61mount=10",
    query + "&status=Failure",
    query + "&unexpected=1",
    query.replace("amount=10&", ""),
    query.replace("10&", "1e1&"),
    query.replace("10&", "10.001&"),
    query.replace("10&", "0&"),
    query.replace(orderid, "bad%20id"),
    query.replace("Success", "Pending"),
    query.replace(/&mobile=\d+/, ""),
    query + "%0A",
    query + "a".repeat(2048),
  ])
    await send(bad, 400);
  for (const method of ["HEAD", "POST"]) await send(query, 405, method);
  assert.deepEqual(calls.claims, []);
});

test("callback is opt-in and blocked in production even with credentials", async (t) => {
  const { env, calls, send } = await fixture(t);
  for (const key of [
    "BBPS_CALLBACK_ENABLED",
    "BBPS_STATUS_ENABLED",
    "INSPAY_TOKEN",
    "APP_ENV",
  ]) {
    const original = env[key];
    delete env[key];
    await send(query, 503);
    env[key] = original;
  }
  env.APP_ENV = "production";
  await send(query, 503);
  assert.deepEqual(calls.claims, []);
});

test("BBPS throttle is isolated from pay-in and receipt fails closed on storage errors", async (t) => {
  const keys = [];
  let count = 601;
  const throttle = createCallbackThrottle("bbps", {
    getPrefix: () => "test",
    getClient: async () => ({
      async eval(_script, options) {
        keys.push(...options.keys);
        if (!count) throw Error("private Redis error");
        return count;
      },
    }),
  });
  const { calls, send } = await fixture(t, {
    throttle,
    claim: () => {
      throw Error("private DB error");
    },
  });
  await send(query, 429);
  assert.deepEqual(keys, ["test:bbps:callback:receipts"]);
  count = 0;
  await send(query, 503);
  assert.deepEqual(calls.claims, []);
  count = 1;
  await send(query, 503);
  assert.equal(calls.claims.length, 1);
  assert.deepEqual(calls.requests, []);
});
