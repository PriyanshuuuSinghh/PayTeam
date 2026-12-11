import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import "../../../setupEnv.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../../../../src/config/auth.js";
import pool from "../../../../src/config/db.js";
import { errorHandler } from "../../../../src/middlewares/error.middleware.js";
import authModel from "../../../../src/modules/auth/auth.model.js";

test("funded reconciliation requires an active admin and rejects invalid body fields", async (t) => {
  const { default: adminRoutes } = await import("../../../../src/modules/admin/admin.routes.js");
  t.mock.method(authModel, "getAdminAccess", async (id) =>
    ({ "1": "admin", "2": "active", "3": "inactive" })[id]);
  const getConnection = t.mock.method(pool, "getConnection", async () => {
    throw new Error("Rejected reconciliation must not start a transaction");
  });

  const app = express();
  app.use(express.json());
  app.use("/api/admin", adminRoutes);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");

  const url = `http://127.0.0.1:${server.address().port}/api/admin/dmt-funded-payouts/fixture-request/reconcile`;
  const outcome = { amount: "84.00", status: "FAILED", evidenceReference: "dashboard-fixture" };
  function post(userId, body = outcome) {
    const headers = { "Content-Type": "application/json" };
    if (userId) {
      const token = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
        subject: userId, issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: "5m",
      });
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  }

  assert.equal((await post()).status, 401);
  assert.equal((await post("2")).status, 403);
  assert.equal((await post("3")).status, 401);
  for (const body of [
    { ...outcome, adminId: "2" },
    { ...outcome, requestId: "other-request" },
    { amount: "84.00", status: "FAILED" },
  ]) {
    const response = await post("1", body);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), {
      success: false,
      message: "Unexpected payout reconciliation fields",
      code: "VALIDATION_ERROR",
    });
  }
  assert.equal(getConnection.mock.callCount(), 0);
});
