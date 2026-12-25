import assert from "node:assert/strict";
import test from "node:test";
import { get } from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import pool from "../src/config/db.js";
import authModel from "../src/modules/auth/auth.model.js";
import router, { listOwnLoginHistory, officialLegalUrl, readPage } from "../src/modules/auth/customerSettings.routes.js";
import { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } from "../src/config/auth.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";

test("customer history queries only verified user login outcomes with stable bounded pagination", async () => {
  const calls = [];
  const db = { async execute(sql, params) {
    calls.push({ sql, params });
    return calls.length === 1 ? [[{ total: 21 }]] : [[{ id: "1", status: "success" }]];
  } };
  const data = await listOwnLoginHistory("42", 99, db);
  assert.deepEqual(data, { rows: [{ id: "1", status: "success" }], total: 21, page: 3, pageCount: 3, pageSize: 10 });
  for (const { sql, params } of calls) {
    assert.match(sql, /WHERE user_id = \? AND event_type = 'login' AND event_stage = 'outcome'/);
    assert.equal(params[0], "42");
  }
  assert.deepEqual(calls[1].params, ["42", 10, 20]);
  assert.match(calls[1].sql, /ORDER BY created_at DESC, id DESC LIMIT \? OFFSET \?/);
  assert.doesNotMatch(calls[1].sql, /mobile|risk_reason|latitude|message|password/);
  assert.equal(readPage({}), 1);
  assert.equal(readPage({ page: "2" }), 2);
  for (const bad of [{ page: "0" }, { page: "-1" }, { page: ["1", "2"] }, { page: "1000000" }, { userId: "43" }]) {
    assert.throws(() => readPage(bad), { statusCode: 400 });
  }
});

test("only absolute HTTPS legal URLs without credentials are allowed", () => {
  assert.equal(officialLegalUrl("https://payteam.example/privacy"), "https://payteam.example/privacy");
  for (const value of ["", "http://payteam.example", "javascript:alert(1)", "/terms", "https://user:password@payteam.example"]) {
    assert.equal(officialLegalUrl(value), null);
  }
});

test("customer settings HTTP authorization blocks unauthenticated, revoked and admin accounts and cannot select another user's history", async t => {
  let role = 2;
  let active = true;
  const queries = [];
  t.mock.method(authModel, "findActiveUserById", async (id, version) => {
    assert.equal(id, "42");
    return active && version === 0 ? { id, role_id: role, status: "active" } : null;
  });
  t.mock.method(pool, "execute", async (sql, params) => {
    queries.push(params);
    return sql.includes("COUNT(*)") ? [[{ total: 0 }]] : [[]];
  });
  const app = express();
  app.use("/settings", router);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/settings`;
  // An OS-assigned local port can be blocked by Fetch. Use native HTTP for this test.
  async function request(path, options = {}) {
    const response = await new Promise((resolve, reject) => {
      get(base + path, options, resolve).on("error", reject);
    });
    let body = "";
    response.setEncoding("utf8");
    for await (const chunk of response) body += chunk;
    return { status: response.statusCode, headers: new Headers(response.headers), body: JSON.parse(body) };
  }
  const headers = { authorization: `Bearer ${jwt.sign({ ver: 0 }, getAuthConfig().secret, {
    subject: "42", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: 300,
  })}`, "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0", "x-forwarded-for": "203.0.113.20" };
  assert.equal((await request("/login-history")).status, 401);
  active = false;
  assert.equal((await request("/login-history", { headers })).status, 401);
  active = true; role = 1;
  assert.equal((await request("/login-history", { headers })).status, 403);
  role = 2;
  assert.equal((await request("/login-history?userId=43", { headers })).status, 400);
  assert.equal(queries.length, 0);
  const history = await request("/login-history?page=2", { headers });
  assert.equal(history.status, 200);
  assert.equal(history.headers.get("cache-control"), "no-store");
  assert.deepEqual(history.body.data, { rows: [], total: 0, page: 1, pageCount: 1, pageSize: 10 });
  assert.deepEqual(queries, [["42"], ["42", 10, 0]]);
  const session = await request("/current-session", { headers });
  assert.equal(session.status, 200);
  assert.deepEqual(session.body.data, { deviceType: "Desktop", browser: "Chrome", operatingSystem: "Windows", ipAddress: "127.0.0.1" });
  assert.equal((await request("/legal", { headers })).status, 200);
});
