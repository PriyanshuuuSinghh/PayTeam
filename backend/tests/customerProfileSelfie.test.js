import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import pool from "../src/config/db.js";
import authModel from "../src/modules/auth/auth.model.js";
import { r2Storage } from "../src/config/r2.js";
import { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } from "../src/config/auth.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import router from "../src/modules/auth/customerProfile.routes.js";
import { selectProfileSelfie } from "../src/modules/kyc/media/profileSelfie.service.js";

const asset = (id, status = "uploaded") => ({
  id, case_id: 7, asset_type: "selfie", status,
  storage_provider: "r2", storage_key: "private/fixture-" + id, mime_type: "image/jpeg",
});

test("profile selection prioritizes exactly one verified selfie, never guesses between ties", () => {
  const a = asset(1), b = asset(2), c = asset(3, "verified"), d = asset(4, "verified");
  assert.equal(selectProfileSelfie([]), null);
  assert.equal(selectProfileSelfie([a]), a);
  assert.equal(selectProfileSelfie([a, b]), null);
  assert.equal(selectProfileSelfie([a, b, c]), c);
  assert.equal(selectProfileSelfie([c, d, a]), null);
  assert.equal(selectProfileSelfie([asset(5, "rejected")]), null);
  assert.equal(selectProfileSelfie([{ ...c, asset_type: "shop_image" }]), null);
});

test("selfie endpoint is owner-only, uses a private five-minute URL and never returns storage metadata", async t => {
  let role = 2;
  let active = true;
  let rows = [asset(1), asset(2, "verified")];
  const read = t.mock.method(authModel, "findActiveUserById", async (id, version) => {
    assert.equal(id, "42");
    return active && version === 0 ? { id, role_id: role, status: "active" } : null;
  });
  const query = t.mock.method(pool, "execute", async (sql, args) => {
    assert.deepEqual(args, ["42"]);
    assert.match(sql, /WHERE user_id = \?/);
    assert.match(sql, /asset_type = 'selfie'/);
    assert.match(sql, /ORDER BY \(status = 'verified'\) DESC, id DESC\s+LIMIT 2/);
    return [rows];
  });
  let unavailable = false;
  const sign = t.mock.method(r2Storage, "sign", async (key, ttl) => {
    assert.equal(key, "private/fixture-2");
    assert.equal(ttl, 300);
    if (unavailable) throw new Error("synthetic storage outage");
    return "https://example.test/signed-selfie";
  });
  const app = express();
  app.use("/profile", router);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once("listening", resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/profile/selfie`;
  const headers = { authorization: `Bearer ${jwt.sign({ ver: 0 }, getAuthConfig().secret, {
    subject: "42", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: 300,
  })}` };
  assert.equal((await fetch(endpoint)).status, 401);
  active = false;
  assert.equal((await fetch(endpoint, { headers })).status, 401);
  active = true; role = 1;
  assert.equal((await fetch(endpoint, { headers })).status, 403);
  role = 2;
  assert.equal((await fetch(endpoint + "?userId=43", { headers })).status, 400);
  assert.equal(query.mock.callCount(), 0);
  assert.equal(sign.mock.callCount(), 0);
  const response = await fetch(endpoint, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { data } = await response.json();
  assert.deepEqual(Object.keys(data), ["documentUrl", "expiresAt"]);
  assert.equal(data.documentUrl, "https://example.test/signed-selfie");
  assert.ok(Date.parse(data.expiresAt) - Date.now() > 290_000);
  rows = [asset(3), asset(4)];
  assert.equal((await (await fetch(endpoint, { headers })).json()).data, null);
  rows = [];
  assert.equal((await (await fetch(endpoint, { headers })).json()).data, null);
  rows = [asset(2, "verified")];
  unavailable = true;
  assert.equal((await fetch(endpoint, { headers })).status, 503);
  assert.equal(sign.mock.callCount(), 2);
  assert.equal(query.mock.callCount(), 4);
  assert.ok(read.mock.callCount() >= 4);
});
