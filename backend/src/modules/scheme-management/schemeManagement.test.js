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
import { requireDefaultScheme } from "./schemeResolution.js";
import { parsePricing } from "./schemePricing.validator.js";
import { parseAssignment, parseConfiguration, parseCreate, parseId, parsePagination, parseSchemeListQuery, parseUpdate, validateEmptyAction } from "./schemeManagement.validator.js";

test("scheme input validation restricts metadata and validates identifiers, pagination and draft changes", () => {
  const invalid = { statusCode: 400 };
  assert.equal(parseId("18446744073709551615", "scheme"), "18446744073709551615");
  for (const value of ["0", "01", "-1", "18446744073709551616", "1 OR 1=1"]) {
    assert.throws(() => parseId(value, "scheme"), invalid);
  }
  assert.deepEqual(parsePagination({ limit: "100", offset: "0" }), { limit: 100, offset: 0 });
  assert.deepEqual(parseSchemeListQuery({ search: " Default ", status: "active", limit: "20" }),
    { search: "Default", status: "active", limit: 20, offset: 0 });
  assert.throws(() => parseSchemeListQuery({ status: "enabled" }), invalid);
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

test("operator pricing normalizes exact decimals and rejects ambiguous or incomplete rules", () => {
  const disabled = { type: "disabled" };
  assert.deepEqual(parsePricing({ charge: { type: "flat", value: "1.2" }, cashback: { type: "percentage", value: "0.125" } }),
    { charge: { type: "flat", value: "1.20" }, cashback: { type: "percentage", value: "0.1250" } });
  const slabs = { type: "slab", slabs: [{ upTo: "900.01", type: "flat", value: "2" }, { upTo: null, type: "percentage", value: "3" }] };
  assert.equal(parsePricing({ charge: slabs, cashback: disabled }).charge.slabs[1].value, "3.0000");
  for (const charge of [undefined, { type: "flat", value: 0 }, { type: "flat", value: "-1" },
    { type: "flat", value: "1.001" }, { type: "percentage", value: "100.0001" }, { type: "disabled", value: "0" },
    { type: "slab", slabs: [{ upTo: "1", type: "flat", value: "0" }, { upTo: "1", type: "flat", value: "0" }, slabs.slabs[1]] },
    { type: "slab", slabs: [slabs.slabs[0], { ...slabs.slabs[1], upTo: "1000" }] }]) {
    assert.throws(() => parsePricing({ charge, cashback: disabled }), { statusCode: 400 });
  }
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
    ["GET", "/1/versions/1/services"], ["PUT", "/1/versions/1/services/1"],
    ["POST", "/1/activate"], ["POST", "/1/deactivate"], ["PUT", "/1/default"], ["GET", "/customers/1/resolution"],
    ["GET", "/assignment-options"], ["GET", "/customers/1/assignment-history"],
    ["GET", "/1/customers"], ["GET", "/1/audit"], ["GET", "/1/services"],
    ["PUT", "/customers/1/assignment"], ["PUT", "/customers/assignments"],
    ["POST", "/pricing/preview"], ["POST", "/1/versions/1/publish"], ["GET", "/1/versions/1/services/1/operators"],
    ["PUT", "/1/versions/1/services/1/operators/1/pricing"]]) {
    assert.equal((await request(path, { method })).status, 401);
    assert.equal((await request(path, { method, id: "2" })).status, 403);
  }
  assert.equal((await request("", { id: "3" })).status, 401);
  assert.equal((await request("", { id: "1", expiresIn: -1 })).status, 401);
  assert.equal((await request("/18446744073709551616", { id: "1" })).status, 400);
  assert.equal((await request("/1", { method: "PATCH", id: "1", body: { status: 1 } })).status, 400);
  assert.equal((await request("/1/versions", { method: "POST", id: "1", body: { status: "published" } })).status, 400);
  assert.equal((await request("/1/versions/1/publish", { method: "POST", id: "1", body: { force: true } })).status, 400);
  assert.equal((await request("/customers/assignments", { method: "PUT", id: "1", body: { schemeId: "1", customerIds: [] } })).status, 400);
  t.mock.method(model, "findScheme", async (id) => ({ id }));
  t.mock.method(model, "findLatestVersion", async () => null);
  const services = t.mock.method(model, "listServiceIdentities", async () => {
    throw Object.assign(new Error("Private database details"), {
      code: "ER_NO_SUCH_TABLE", sqlMessage: "Table 'payteam_kyc.scheme_service_identities' doesn't exist",
    });
  });
  for (const id of ["1", "2"]) {
    const response = await request(`/${id}/services?limit=10&offset=0`, { id: "1" });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      success: false, message: "Service temporarily unavailable", code: "SCHEME_SERVICE_SCHEMA_NOT_READY",
    });
  }
  assert.equal(services.mock.callCount(), 2);
  services.mock.mockImplementation(async () => {
    throw Object.assign(new Error("Database connection failed"), { code: "ECONNREFUSED" });
  });
  const outage = await request("/1/services?limit=10&offset=0", { id: "1" });
  assert.equal(outage.status, 503);
  assert.equal((await outage.json()).code, "SERVICE_UNAVAILABLE");
  assert.equal(db.mock.callCount(), 0);
});
