import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import "../../auth/setupEnv.js";
import pool from "../../../config/db.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../../../config/auth.js";
import { errorHandler, notFound } from "../../../middlewares/error.middleware.js";
import authModel from "../../auth/auth.model.js";

test("analytics summary denies unauthenticated and non-admin callers", async (t) => {
  const { default: router } = await import("../admin.routes.js");

  const app = express();
  app.use("/api/admin", router);
  app.use(notFound, errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");

  t.mock.method(authModel, "getAdminAccess", async (id) =>
    ({ "1": "admin", "2": "active", "3": "inactive" })[id]);
  t.mock.method(pool, "execute", async () => [[]]);

  function request(id, { expiresIn = "1h", search = "" } = {}) {
    const token = id && jwt.sign({ ver: 0 }, getAuthConfig().secret, {
      subject: id, issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn,
    });
    return fetch(`http://127.0.0.1:${server.address().port}/api/admin/analytics-summary${search}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  }

  assert.equal((await request()).status, 401);
  assert.equal((await request("2")).status, 403);
  assert.equal((await request("3")).status, 401);
  assert.equal((await request("1", { expiresIn: -1 })).status, 401);

  const response = await request("1");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.data.daily.length, 7);
  assert.equal(body.data.totals.topUpRequests, 0);
  assert.deepEqual(body.data.gatewayPerformance, [
    { code: "SILVER_PG_5", name: "Silver PG 5", totals: body.data.totals },
  ]);
  assert.equal(body.data.operatorAttribution, "unavailable");
  assert.equal(await request("2", { search: "?startDate=2026-11-21&endDate=2026-11-21" }).then(r => r.status), 403);
  assert.equal(await request("1", { search: "?startDate=2026-11-21" }).then(r => r.status), 400);
  assert.equal(await request("1", { search: "?operator=unassigned" }).then(r => r.status), 400);
  const custom = await (await request("1", { search: "?startDate=2024-01-01&endDate=2024-01-02" })).json();
  assert.equal(custom.data.daily.length, 2);
  assert.equal(custom.data.window.timezone, "Asia/Kolkata");
});
