import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { gatewayCodes } from "../src/modules/payments/payin/payinGateways.js";
import {
  createStatusCheckCapability,
  createStatusCheckService,
  StatusCheckUnconfirmedError,
} from "../src/modules/admin/operations/statusCheck.service.js";
import { createAdminOperationsRouter } from "../src/modules/admin/operations/operations.routes.js";
import ApiError from "../src/utils/ApiError.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";

const requestId = "d028b903-a306-4212-824e-a1d613d83da2";
const env = {
  PAYTEAM_PAYIN_ROUTES_ENABLED: "true",
  BBPS_STATUS_ENABLED: "true",
  INSPAY_USERNAME: "fixture-user",
  INSPAY_TOKEN: "fixture-token",
  NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "true",
};
for (const gateway of gatewayCodes) {
  env[
    "NIXASOFT_" + gateway.replace("PREMIUM_PG_3", "PREMIUM_PG3") + "_API_TOKEN"
  ] = "fixture-token";
  env[
    "NIXASOFT_" +
      gateway.replace("PREMIUM_PG_3", "PREMIUM_PG3") +
      "_STATUS_SERVICE"
  ] = "fixture-service";
}

test("all five configured PGs and BBPS expose eligible checks, including paused checkout", () => {
  const available = createStatusCheckCapability(env);
  for (const gateway of gatewayCodes) {
    for (const status of ["INITIATED", "PENDING"])
      assert.equal(
        available({ service: "PG", gateway, status }),
        true,
        gateway,
      );
    for (const status of ["SUCCESS", "REVERSED", "FAILED"])
      assert.equal(available({ service: "PG", gateway, status }), false);
    assert.equal(
      createStatusCheckCapability({
        ...env,
        ["NIXASOFT_" +
        gateway.replace("PREMIUM_PG_3", "PREMIUM_PG3") +
        "_API_TOKEN"]: "",
      })({ service: "PG", gateway, status: "PENDING" }),
      false,
    );
  }
  assert.equal(available({ service: "BBPS", status: "PENDING" }), true);
  assert.equal(available({ service: "BBPS", status: "SUCCESS" }), false);
  assert.equal(available({ service: "DMT", status: "PENDING" }), false);
  assert.equal(available({ service: "DMT_TEST", status: "UNKNOWN" }), false);
  assert.equal(
    available({ service: "PG", gateway: "UNSUPPORTED", status: "PENDING" }),
    false,
  );
  assert.equal(
    createStatusCheckCapability({ ...env, BBPS_STATUS_ENABLED: "false" })({
      service: "BBPS",
      status: "PENDING",
    }),
    false,
  );
  assert.equal(
    createStatusCheckCapability({
      ...env,
      NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "false",
    })({ service: "PG", gateway: "PREMIUM_PG_3", status: "PENDING" }),
    false,
  );
  assert.equal(
    createStatusCheckCapability({
      ...env,
      PAYTEAM_PAYIN_ROUTES_ENABLED: "false",
    })({ service: "PG", gateway: "SILVER_PG_1", status: "PENDING" }),
    false,
  );
});

function fixture(
  service,
  {
    status = "PENDING",
    gateway = "SILVER_PG_1",
    missing = false,
    error,
    deferred = false,
    limited = false,
    providerReference = null,
  } = {},
) {
  const events = [],
    diagnostics = [];
  let current = {
    customerId: "35",
    requestId,
    gateway,
    status,
    flagged: 1,
    providerReference,
    utr: null,
  };
  const db = {
    execute: async (sql, args) => {
      assert.match(
        sql,
        service === "PG"
          ? /^SELECT[\s\S]+FROM payment_transactions WHERE request_id=\?$/
          : /^SELECT[\s\S]+FROM bbps_orders WHERE request_id=\?$/,
      );
      assert.deepEqual(args, [requestId]);
      events.push("read");
      return [missing ? [] : [{ ...current }]];
    },
  };
  const finish = () => {
    if (error) throw error;
    if (!deferred)
      current = {
        ...current,
        status: "SUCCESS",
        flagged: 0,
        providerReference: "ORDER-2",
        utr: "BANK-2",
      };
    return {
      providerStatus: deferred ? "PENDING" : "SUCCESS",
      verificationResult: "VERIFIED",
      settlementStatus: "PENDING",
      payment_url: "private",
      providerResponse: { token: "private" },
    };
  };
  const payin = {
    refreshForReconciliation: async (args) => {
      assert.equal(service, "PG");
      assert.deepEqual(args, { userId: "35", requestId });
      events.push("pg");
      return finish();
    },
  };
  const bbps = {
    readOrder: async (...args) => {
      assert.equal(service, "BBPS");
      assert.deepEqual(args, ["35", requestId, { refresh: true }]);
      events.push("bbps");
      return finish();
    },
  };
  const throttle = async (actor, op) => {
    assert.equal(op, "refresh");
    events.push("throttle:" + actor);
    if (limited) throw Object.assign(new Error("limited"), { statusCode: 429 });
  };
  return {
    events,
    diagnostics,
    api: createStatusCheckService(db, {
      env,
      payin,
      bbps,
      throttle,
      log: (...args) => diagnostics.push(args),
    }),
  };
}
test("PG checks use the recorded customer for every registered gateway; no raw provider data returned", async () => {
  for (const gateway of gatewayCodes) {
    const f = fixture("PG", { gateway });
    const result = await f.api.check("1", { service: "PG", requestId });
    assert.deepEqual(f.events, [
      "read",
      "throttle:1",
      "throttle:35",
      "pg",
      "read",
    ]);
    assert.deepEqual(result, {
      requestId,
      status: "SUCCESS",
      providerStatus: "SUCCESS",
      verificationResult: "VERIFIED",
      settlementStatus: "PENDING",
      providerReference: "ORDER-2",
      utr: "BANK-2",
      flagged: false,
      statusCheckAvailable: false,
    });
  }
});
test("BBPS calls the existing read/refresh flow and may remain pending", async () => {
  for (const deferred of [false, true]) {
    const f = fixture("BBPS", { deferred });
    const result = await f.api.check("1", { service: "BBPS", requestId });
    assert.deepEqual(f.events, [
      "read",
      "throttle:1",
      "throttle:35",
      "bbps",
      "read",
    ]);
    assert.equal(result.status, deferred ? "PENDING" : "SUCCESS");
    assert.equal(result.providerStatus, null);
    assert.equal(result.statusCheckAvailable, deferred);
  }
});
test("status check fails closed for unsupported, malformed, missing, terminal and throttled transactions", async () => {
  const f = fixture("PG");
  for (const body of [
    { service: "DMT", requestId },
    { service: "PG", requestId: "x" },
    { service: "BBPS", requestId: "bad" },
    { service: "PG", requestId, customerId: "35" },
    { service: "PG", requestId, status: "SUCCESS" },
  ])
    await assert.rejects(f.api.check("1", body), { statusCode: 400 });
  assert.deepEqual(f.events, []);
  for (const [options, status, events] of [
    [{ missing: true }, 404, ["read"]],
    [{ status: "SUCCESS" }, 409, ["read"]],
    [{ gateway: "UNKNOWN" }, 409, ["read"]],
    [{ limited: true }, 429, ["read", "throttle:1"]],
  ]) {
    const g = fixture("PG", options);
    await assert.rejects(g.api.check("1", { service: "PG", requestId }), {
      statusCode: status,
    });
    assert.deepEqual(g.events, events);
  }
  const error = new Error("provider unavailable"),
    g = fixture("PG", { error });
  await assert.rejects(g.api.check("1", { service: "PG", requestId }), error);
  assert.deepEqual(g.events, ["read", "throttle:1", "throttle:35", "pg"]);
});
test("guarded route uses authenticated admin and rejects any manual status or customer fields", async (t) => {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use(
    "/admin",
    createAdminOperationsRouter({
      db: {},
      guard: (req, res, next) => {
        req.user = { id: "1" };
        next();
      },
      statusCheck: {
        canCheck: () => false,
        check: async (...args) => {
          calls.push(args);
          return { status: "PENDING" };
        },
      },
    }),
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const url =
    "http://127.0.0.1:" +
    server.address().port +
    "/admin/reconciliation/check-status/PG/" +
    requestId;
  const send = (body) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  for (const body of [
    { status: "SUCCESS" },
    { userId: "35" },
    { amount: 100 },
    { utr: "manual" },
  ])
    assert.equal((await send(body)).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await send({})).status, 200);
  assert.deepEqual(calls, [["1", { service: "PG", requestId }]]);
});

test("unconfirmed provider and settlement outcomes produce safe diagnostics, never an invented status", async () => {
  for (const [stage, cause] of [
    ["provider_status", "PG1_STATUS_SERVICE_MISMATCH"],
    ["apply_verified_status", "ER_CHECK_CONSTRAINT_VIOLATED"],
  ]) {
    const error = Object.assign(
      new ApiError(503, "sensitive-message", [], "PG5_RECONCILIATION_REQUIRED"),
      {
        verificationStage: stage,
        verificationCause: cause,
        verificationDiagnostic: {
          reason: "AUTH_REJECTED",
          httpStatus: 401,
          providerStatus: "ERR",
          token: "sensitive-token",
          raw: "sensitive-response",
        },
      },
    );
    const f = fixture("PG", {
      gateway: "SILVER_PG_1",
      error,
      providerReference: "private-order",
    });
    await assert.rejects(
      f.api.check("1", { service: "PG", requestId }),
      (e) =>
        e instanceof StatusCheckUnconfirmedError &&
        e.statusCode === 503 &&
        !e.message.includes("sensitive"),
    );
    assert.deepEqual(f.events, ["read", "throttle:1", "throttle:35", "pg"]);
    assert.deepEqual(f.diagnostics, [
      [
        "[PayTeam Reconciliation Check]",
        {
          gateway: "SILVER_PG_1",
          requestSuffix: requestId.slice(-4),
          recordedStatus: "PENDING",
          hasProviderReference: true,
          stage,
          cause,
          ...(stage === "provider_status"
            ? {
                reason: "AUTH_REJECTED",
                httpStatus: 401,
                providerStatus: "ERR",
              }
            : {}),
        },
      ],
    ]);
  }
  const f = fixture("PG", {
    error: new ApiError(503, "private", [], "PG5_RECONCILIATION_REQUIRED"),
  });
  await assert.rejects(f.api.check("1", { service: "PG", requestId }), {
    statusCode: 503,
  });
  assert.equal(f.diagnostics[0][1].cause, "MISSING_PROVIDER_REFERENCE");
});
test("admin route preserves HTTP 503 and returns only fixed actionable verification messages", async (t) => {
  const app = express();
  app.use(express.json());
  const f = fixture("PG", {
    gateway: "SILVER_PG_1",
    providerReference: "private-order",
    error: Object.assign(
      new ApiError(503, "private-message", [], "PG5_RECONCILIATION_REQUIRED"),
      {
        verificationStage: "provider_status",
        verificationCause: "PG1_REFERENCE_MISMATCH",
      },
    ),
  });
  app.use(
    "/admin",
    createAdminOperationsRouter({
      db: {},
      guard: (req, res, next) => {
        req.user = { id: "1" };
        next();
      },
      statusCheck: f.api,
    }),
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const response = await fetch(
    "http://127.0.0.1:" +
      server.address().port +
      "/admin/reconciliation/check-status/PG/" +
      requestId,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    success: false,
    code: "PG5_RECONCILIATION_REQUIRED",
    message:
      "The provider could not confirm this transaction. Check again later.",
  });
  assert.equal(f.diagnostics[0][1].cause, "PG1_REFERENCE_MISMATCH");
});

test("admin receives actual observed provider status separately from unchanged recorded payment", async () => {
  for (const gateway of gatewayCodes) {
    const row = {
      customerId: "35",
      requestId,
      gateway,
      status: "PENDING",
      flagged: 1,
      providerReference: "stored-order",
      utr: null,
    };
    const events = [],
      logs = [];
    const db = { execute: async () => [[{ ...row }]] };
    const api = createStatusCheckService(db, {
      env,
      throttle: async () => {},
      log: (...args) => logs.push(args),
      payin: {
        refreshForReconciliation: async (args) => {
          events.push(args);
          return {
            providerStatus: "SUCCESS",
            verificationResult: "VERIFIED_NOT_APPLIED",
            verificationIssue: "PG5_EVIDENCE_MISMATCH",
            privateData: "never-return",
          };
        },
      },
    });
    const result = await api.check("1", { service: "PG", requestId });
    assert.deepEqual(events, [{ userId: "35", requestId }]);
    assert.deepEqual(result, {
      requestId,
      status: "PENDING",
      providerStatus: "SUCCESS",
      verificationResult: "VERIFIED_NOT_APPLIED",
      settlementStatus: null,
      providerReference: "stored-order",
      utr: null,
      flagged: true,
      statusCheckAvailable: true,
    });
    assert.equal(logs[0][1].cause, "PG5_EVIDENCE_MISMATCH");
  }
});
