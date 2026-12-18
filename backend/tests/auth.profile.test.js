import assert from "node:assert/strict";
import { test } from "node:test";
import { get } from "node:http";
import "../src/modules/auth/setupEnv.js";
import jwt from "jsonwebtoken";
import app from "../src/app.js";
import pool from "../src/config/db.js";
import authModel from "../src/modules/auth/auth.model.js";
import { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } from "../src/config/auth.js";

function token(overrides = {}, claims = {}, secret = getAuthConfig().secret) {
  return jwt.sign({ ver: 0, ...claims }, secret, {
    algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE,
    subject: "42", expiresIn: "1h", ...overrides,
  });
}

async function withServer(run) {
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    await run(async (bearer, query = "") => {
      // The OS can assign a port that Fetch blocks. Use native HTTP for this local test.
      const response = await new Promise((resolve, reject) => {
        get(`${base}/api/auth/me${query}`, {
          headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
        }, resolve).on("error", reject);
      });
      let body = "";
      response.setEncoding("utf8");
      for await (const chunk of response) body += chunk;
      return {
        status: response.statusCode,
        headers: new Headers(response.headers),
        body: JSON.parse(body),
      };
    });
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test("profile endpoint uses exactly one active-owner SQL query for either role", async (t) => {
  let role = 1;
  let queries = 0;
  t.mock.method(authModel, "isUserActive", async () => assert.fail("redundant active-account lookup"));
  t.mock.method(pool, "execute", async (sql, params) => {
    queries++;
    assert.deepEqual(params, ["42", 0]);
    assert.match(sql, /WHERE u\.id = \? AND u\.status = 'active'/);
    assert.match(sql, /JOIN roles r ON r\.id = u\.role_id/);
    assert.doesNotMatch(sql, /password_hash|SELECT \*/i);
    return [[{ id: "42", status: "active", name: "Synthetic Account", role_id: role,
      role_name: role === 1 ? "Admin" : "User", password_hash: "must-not-escape",
      kyc_case_id: role === 1 ? null : 13, kyc_status: "pending",
      kyc_steps_completed: 2, kyc_completed_steps_csv: "1,2", kyc_current_step: 3 }]];
  });
  await withServer(async request => {
    for (role of [1, 2]) {
      const before = queries;
      const { status, headers, body } = await request(token({}, { role_id: 999 }), "?userId=99");
      assert.equal(status, 200);
      assert.equal(queries, before + 1);
      assert.equal(headers.get("cache-control"), "no-store");
      assert.equal(body.data.id, "42");
      assert.equal(body.data.role_id, role);
      assert.equal(body.data.status, "active");
      assert.equal(Object.hasOwn(body.data, "password_hash"), false);
      assert.deepEqual(body.data.kyc?.completedSteps ?? null, role === 1 ? null : [1, 2]);
    }
  });
});

test("profile endpoint rejects invalid JWTs without any database read", async (t) => {
  let queries = 0;
  t.mock.method(pool, "execute", async () => { queries++; return [[]]; });
  const invalid = [null, "malformed", token({ expiresIn: -1 }),
    token({ issuer: "invalid" }), token({ audience: "invalid" }), token({ subject: "0" }),
    token({ subject: "abc" }), token({}, {}, "different-unit-test-secret"),
    token({ algorithm: "HS384" }), token({ noTimestamp: true }),
    token({}, { ver: undefined }), token({}, { ver: "0" }), token({}, { ver: -1 }),
    token({}, { ver: 0.5 }), token({}, { ver: 0x100000000 })];
  await withServer(async request => {
    for (const bearer of invalid) {
      const response = await request(bearer);
      assert.equal(response.status, 401);
      assert.equal(response.body.code, "UNAUTHORIZED");
    }
  });
  assert.equal(queries, 0);
});

test("profile endpoint checks active status on every request and fails closed on database errors", async (t) => {
  let queries = 0;
  let state = "active";
  t.mock.method(pool, "execute", async (sql, params) => {
    queries++;
    assert.deepEqual(params, ["42", 0]);
    assert.match(sql, /u\.status = 'active'/);
    if (state === "unavailable") throw new Error("private SQL diagnostic");
    return [state === "active" ? [{ id: "42", status: "active", role_id: 2 }] : []];
  });
  await withServer(async request => {
    const bearer = token();
    assert.equal((await request(bearer)).status, 200);
    state = "blocked";
    const blocked = await request(bearer);
    assert.equal(blocked.status, 401);
    assert.equal(blocked.body.code, "UNAUTHORIZED");
    state = "unavailable";
    const unavailable = await request(bearer);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.body.code, "SERVICE_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(unavailable.body), /private SQL diagnostic/);
  });
  assert.equal(queries, 3);
});
