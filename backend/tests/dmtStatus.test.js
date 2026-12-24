import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import {
  dmtRequestId,
  insertDmtPayout,
} from "../src/modules/payments/payout/transfer/dmtRequestId.js";
import { configuredDmtStatusCheck } from "../src/modules/payments/payout/providers/nixasoft/dmtNixasoftPayout.js";
import { createDmtCallbackRouter } from "../src/modules/payments/payout/reconciliation/dmtCallback.routes.js";

const env = {
  NIXASOFT_DMT_STATUS_CHECK_ENABLED: "true",
  NIXASOFT_DMT_PAYOUT_API_TOKEN: "test",
  NIXASOFT_DMT_STATUS_AUTH_TOKEN: "synthetic",
};
const requestId = "PT-DMT-261224-A7F92C81B6D34E20";
const expected = { requestId, amount: "84.00", providerReference: "provider" };
const data = { requestId, apiTxnId: "provider", amount: "84", utr: "UTR1234" };

test("IST date boundary and retry only a duplicate payout request ID", async () => {
  const midnight = Date.parse("2026-12-23T18:30:00Z");
  assert.match(dmtRequestId(midnight - 1), /^PT-DMT-261223-[A-F0-9]{16}$/);
  assert.match(dmtRequestId(midnight), /^PT-DMT-261224-[A-F0-9]{16}$/);
  const duplicate = {
    code: "ER_DUP_ENTRY",
    sqlMessage: "Duplicate entry 'x' for key 'payouts.uq_payout_request_id'",
  };
  const ids = [];
  const saved = await insertDmtPayout((id) => {
    ids.push(id);
    if (ids.length === 1) throw duplicate;
  });
  assert.equal(saved, ids[1]);
  assert.notEqual(ids[0], ids[1]);
  for (const [error, limit] of [
    [duplicate, 3],
    [{ ...duplicate, sqlMessage: "for key 'idempotency'" }, 1],
  ]) {
    let count = 0;
    await assert.rejects(
      insertDmtPayout(() => {
        count++;
        throw error;
      }),
      (e) => e === error,
    );
    assert.equal(count, limit);
  }
});

test("report credentials are independent of execution and redirects are refused", async () => {
  assert.equal(configuredDmtStatusCheck({}), null);
  for (const bad of ["", "Basic token", "a\nb"]) {
    assert.throws(() =>
      configuredDmtStatusCheck({ ...env, NIXASOFT_DMT_STATUS_AUTH_TOKEN: bad }),
    );
  }
  const check = configuredDmtStatusCheck(env, async (url, options) => {
    assert.equal(url, "https://api.nixasoft.in/api/payout/report-status");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Basic synthetic");
    assert.equal(options.headers.apiToken, "test");
    assert.deepEqual(JSON.parse(options.body), { requestId });
    return Response.json({ statuscode: "TXN", data });
  });
  assert.deepEqual(await check(expected), {
    status: "SUCCESS",
    requestId,
    providerReference: "provider",
    utr: data.utr,
  });
});

test("only matched reports with consistent evidence can settle", async () => {
  const run = (statuscode, patch) =>
    configuredDmtStatusCheck(env, async () =>
      Response.json({ statuscode, data: { ...data, ...patch } }),
    )(expected);
  assert.equal(
    (await run("TXF", { utr: "", amount: "84.0" })).status,
    "FAILED",
  );
  for (const patch of [
    { requestId: "other" },
    { apiTxnId: "wrong" },
    { amount: "100.00" },
    { amount: "84.001" },
    { amount: 84 },
  ]) {
    assert.equal(await run("TXN", patch), null);
    assert.equal(await run("TXF", { ...patch, utr: "" }), null);
  }
  for (const code of ["TXP", "TXF", "UNKNOWN"])
    assert.equal(await run(code, {}), null);
  assert.equal(await run("TXN", { utr: "" }), null);
  for (const fetchImpl of [
    async () => {
      throw Error("timeout");
    },
    async () => new Response("invalid"),
    async () => Response.json({ statuscode: "TXN", data }, { status: 500 }),
  ])
    assert.equal(
      await configuredDmtStatusCheck(env, fetchImpl)(expected),
      null,
    );
});

test("unsigned callback passes only ID and normalized amount to scheduler", async (t) => {
  const calls = [];
  const app = express();
  app.use(express.json({ limit: "16kb" }));
  app.use(
    "/api/dmt/callback",
    createDmtCallbackRouter({
      env,
      throttle: async () => {},
      repository: { scheduleDmtStatusCheck: (...args) => calls.push(args) },
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const post = async (body) =>
    (
      await fetch(
        "http://127.0.0.1:" + server.address().port + "/api/dmt/callback",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      )
    ).status;
  for (const status of ["SUCCESS", "FAILED", "PENDING"])
    assert.equal(
      await post({
        type: "payout",
        status,
        requestId,
        amount: 84,
        utr: "FAKE",
        orderId: "ignore",
      }),
      200,
    );
  assert.equal(
    await post({ type: "payout", status: "FAILED", requestId, amount: "-84" }),
    400,
  );
  assert.deepEqual(calls, Array(3).fill([requestId, "84.00"]));
});
