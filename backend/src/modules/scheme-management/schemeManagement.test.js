import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import "../auth/setupEnv.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../../config/auth.js";
import { errorHandler, notFound } from "../../middlewares/error.middleware.js";
import authModel from "../auth/auth.model.js";
import model from "./schemeManagement.model.js";
import * as service from "./schemeManagement.service.js";
import { requireDefaultScheme } from "./schemeResolution.js";
import { parseAssignment, parseConfiguration, parseCreate, parseId, parsePagination, parseUpdate, validateEmptyAction } from "./schemeManagement.validator.js";

test("scheme input validation restricts metadata and validates identifiers, pagination and draft changes", () => {
  const invalid = { statusCode: 400 };
  assert.equal(parseId("18446744073709551615", "scheme"), "18446744073709551615");
  for (const value of ["0", "01", "-1", "18446744073709551616", "1 OR 1=1"]) {
    assert.throws(() => parseId(value, "scheme"), invalid);
  }
  assert.deepEqual(parsePagination({ limit: "100", offset: "0" }), { limit: 100, offset: 0 });
  assert.throws(() => parsePagination({ limit: ["1", "2"] }), invalid);
  assert.throws(() => parsePagination({ offset: "100001" }), invalid);
  assert.deepEqual(parseCreate({ code: "SCHEME_1", name: " Name " }), { code: "SCHEME_1", name: "Name", description: null });
  for (const body of [{ code: "LEGACY-25", name: "Name" }, { code: "lower", name: "Name" },
    { code: "X", name: "" }, { code: "X", name: "Name", status: 1 }, { code: "X", name: "Name", description: 1 }]) {
    assert.throws(() => parseCreate(body), invalid);
  }
  assert.deepEqual(parseUpdate({ description: null }), { description: null });
  for (const body of [{}, { code: "NEW" }, { status: 1 }, { createdBy: "1" }]) {
    assert.throws(() => parseUpdate(body), invalid);
  }
  assert.equal(parseConfiguration({ status: 0 }), 0);
  assert.throws(() => parseConfiguration({ status: "1" }), invalid);
  assert.throws(() => validateEmptyAction({ status: "published" }), invalid);
});

test("Add Money configuration saves against a draft version and writes its before/after scheme audit event", async (t) => {
  const originalConfig = {
    enabled: true, effectiveFrom: "2026-11-01T00:00:00.000Z", effectiveTo: null, currency: "INR",
    roundingMode: "HALF_UP", gatewaySelection: "PRIORITY",
    gateways: [{ code: "PREMIUM_PG_3", eligible: true, priority: 1 }], rules: [],
  };
  const audit = [];
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findVersion", async () => ({ id: "4", schemeId: "5", status: "draft" }));
  t.mock.method(model, "findMasterServiceByCode", async () => ({ id: "10", status: 1 }));
  t.mock.method(model, "findPaymentGateway", async () => ({ code: "PREMIUM_PG_3" }));
  t.mock.method(model, "findSchemeServiceByCode", async () => ({ status: 1 }));
  t.mock.method(model, "findAddMoneyConfiguration", async () => null);
  t.mock.method(model, "saveAddMoneyConfiguration", async () => ({
    id: "21", schemeVersionId: "4", serviceCode: "ADD_MONEY", revision: 1, enabled: 1,
    effectiveFrom: new Date(originalConfig.effectiveFrom), effectiveTo: null, currency: "INR",
    roundingMode: "HALF_UP", gatewaySelection: "PRIORITY",
    gateways: [{ code: "PREMIUM_PG_3", eligible: 1, priority: 1, classification: "PREMIUM", providerEnabled: 0, callbackAuthConfirmed: 0, endpoint: "premium-pg-3" }],
    rules: [],
  }));
  t.mock.method(model, "appendAudit", async (_connection, event) => audit.push(event));
  const saved = await service.setAddMoneyConfiguration("5", "4", "ADD_MONEY", originalConfig, "1");
  assert.equal(saved.revision, 1);
  assert.equal(saved.gateways[0].operationallyAvailable, false);
  assert.equal(audit[0].schemeId, "5");
  assert.equal(audit[0].versionId, "4");
  assert.equal(audit[0].actor, "1");
  assert.equal(audit[0].action, "ADD_MONEY_CONFIGURATION_UPDATED");
  assert.equal(audit[0].before, null);
  assert.equal(audit[0].after.rules.length, 0);
});

test("Add Money pricing cannot mutate a published scheme version", async (t) => {
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findVersion", async () => ({ id: "4", schemeId: "5", status: "published" }));
  await assert.rejects(service.setAddMoneyConfiguration("5", "4", "ADD_MONEY", {
    enabled: false, effectiveFrom: "2026-11-01T00:00:00.000Z", effectiveTo: null, currency: "INR",
    roundingMode: "HALF_UP", gatewaySelection: "PRIORITY", gateways: [{ code: "PREMIUM_PG_3", eligible: false, priority: 1 }], rules: [],
  }, "1"), { statusCode: 409, code: "SCHEME_VERSION_IMMUTABLE" });
});

test("publishing a scheme draft rejects overlapping Add Money pricing and audits a successful publication", async (t) => {
  const version = { id: "4", schemeId: "5", versionNumber: 2, status: "draft" };
  const audit = [];
  t.mock.method(model, "transaction", async (work) => work({}));
  t.mock.method(model, "findScheme", async () => ({ id: "5", status: 1 }));
  t.mock.method(model, "findVersion", async () => version);
  const overlap = t.mock.method(model, "findPublishedAddMoneyOverlap", async () => ({ serviceCode: "ADD_MONEY" }));
  const publish = t.mock.method(model, "publishVersion", async () => ({ ...version, status: "published", publishedAt: "2026-11-29T00:00:00.000Z" }));
  t.mock.method(model, "appendAudit", async (_connection, event) => audit.push(event));
  await assert.rejects(service.publishVersion("5", "4", "1"), { statusCode: 409, code: "ADD_MONEY_EFFECTIVE_DATE_CONFLICT" });
  assert.equal(publish.mock.callCount(), 0);
  overlap.mock.mockImplementation(async () => null);
  const published = await service.publishVersion("5", "4", "1");
  assert.equal(published.status, "published");
  assert.equal(publish.mock.callCount(), 1);
  assert.equal(audit[0].action, "SCHEME_VERSION_PUBLISHED");
  assert.equal(audit[0].schemeId, "5");
});

test("default lookup fails closed when the configured row is missing", async () => {
  const connection = {
    async execute(sql) {
      assert.match(sql, /scheme_default/);
      assert.match(sql, /FOR SHARE/);
      return [[]];
    },
  };
  await assert.rejects(requireDefaultScheme(connection), { statusCode: 503, code: "SERVICE_UNAVAILABLE" });
});

test("customer scheme assignment accepts bounded, unique decimal-string identifiers", () => {
  const invalid = { statusCode: 400 };
  assert.deepEqual(parseAssignment({ schemeId: "9" }, "2"), { schemeId: "9", customerIds: ["2"] });
  assert.deepEqual(parseAssignment({ schemeId: "9", customerIds: ["2", "4"] }), { schemeId: "9", customerIds: ["2", "4"] });
  for (const customerIds of [[], ["2", "2"], [2], ["01"], ["18446744073709551616"], Array.from({ length: 101 }, (_, i) => String(i + 1))]) {
    assert.throws(() => parseAssignment({ schemeId: "9", customerIds }), invalid);
  }
  assert.throws(() => parseAssignment({ schemeId: 9 }, "2"), invalid);
  assert.throws(() => parseAssignment({ schemeId: "9", administratorId: "1" }, "2"), invalid);
});

test("scheme admin routes enforce existing authentication and the feature flag", async (t) => {
  const original = process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED;
  t.after(() => {
    if (original === undefined) delete process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED;
    else process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED = original;
  });
  delete process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED;
  const { default: disabled } = await import("../admin/admin.routes.js?schemes-disabled");
  process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED = "true";
  const { default: enabled } = await import("../admin/admin.routes.js");
  const app = express();
  app.use(express.json());
  app.use("/off/api/admin", disabled);
  app.use("/api/admin", enabled);
  app.use(notFound, errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  t.mock.method(authModel, "getAdminAccess", async (id) => ({ "1": "admin", "2": "active", "3": "inactive" })[id]);
  const db = t.mock.method(model, "transaction", async () => assert.fail("Unexpected write"));

  function request(path, { id, method = "GET", body, prefix = "", expiresIn = "1h" } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (id) {
      const token = jwt.sign({}, getAuthConfig().secret, {
        subject: id, issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn,
      });
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(`http://127.0.0.1:${server.address().port}${prefix}/api/admin/schemes${path}`, {
      method, headers, body: JSON.stringify(body),
    });
  }

  assert.equal((await request("", { id: "1", prefix: "/off" })).status, 404);
  for (const [method, path] of [["GET", ""], ["POST", ""], ["PATCH", "/1"], ["GET", "/1/versions"],
    ["POST", "/1/versions"], ["GET", "/1/versions/1"], ["POST", "/1/versions/1/clone"],
    ["POST", "/1/versions/1/publish"], ["GET", "/1/versions/1/add-money/ADD_MONEY"],
    ["PUT", "/1/versions/1/add-money/ADD_MONEY"], ["POST", "/customers/1/add-money-calculation"],
    ["GET", "/1/versions/1/services"], ["PUT", "/1/versions/1/services/1"],
    ["POST", "/1/activate"], ["POST", "/1/deactivate"], ["PUT", "/1/default"], ["GET", "/customers/1/resolution"],
    ["GET", "/assignment-options"], ["GET", "/customers/1/assignment-history"],
    ["PUT", "/customers/1/assignment"], ["PUT", "/customers/assignments"]]) {
    assert.equal((await request(path, { method })).status, 401);
    assert.equal((await request(path, { method, id: "2" })).status, 403);
  }
  assert.equal((await request("", { id: "3" })).status, 401);
  assert.equal((await request("", { id: "1", expiresIn: -1 })).status, 401);
  assert.equal((await request("/18446744073709551616", { id: "1" })).status, 400);
  assert.equal((await request("/1", { method: "PATCH", id: "1", body: { status: 1 } })).status, 400);
  assert.equal((await request("/1/versions", { method: "POST", id: "1", body: { status: "published" } })).status, 400);
  assert.equal((await request("/1/versions/1/publish", { method: "POST", id: "1", body: { unexpected: true } })).status, 400);
  assert.equal((await request("/customers/assignments", { method: "PUT", id: "1", body: { schemeId: "1", customerIds: [] } })).status, 400);
  assert.equal(db.mock.callCount(), 0);
});
