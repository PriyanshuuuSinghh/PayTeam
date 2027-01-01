import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import "../src/modules/auth/setupEnv.js";
import authService from "../src/modules/auth/auth.service.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../src/config/auth.js";
import { errorHandler, notFound } from "../src/middlewares/error.middleware.js";
import { createCoinsRouter } from "../src/modules/payments/coins/coins.routes.js";

test("Coins routes require an active authenticated customer and pass the verified owner", async (t) => {
  t.mock.method(authService, "getCurrentUser", async (id) => ({ role_id: id === "1" ? 1 : 2 }));
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api/payments/coins", createCoinsRouter({ service: {
    async claim(id, body, key) { calls.push(["claim", id, body, key]); return { claimed: true }; },
    async history(id, query) { calls.push(["history", id, query.before]); return { items: [] }; },
  } }));
  app.use(notFound);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/api/payments/coins";
  const body = { sourceType: "PAYIN", requestId: "payment-001" };
  const key = "claim-key-001";
  function request(path, id, payload) {
    const token = id && jwt.sign({ sub: id, ver: 0 }, getAuthConfig().secret, {
      issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: "1h",
    });
    return fetch(base + path, {
      method: payload ? "POST" : "GET",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(payload ? { "Content-Type": "application/json", "Idempotency-Key": key } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
  }
  assert.equal((await request("/history")).status, 401);
  assert.equal((await request("/claim", "1", body)).status, 403);
  assert.equal((await request("/history", "1")).status, 403);
  assert.deepEqual(calls, []);
  const claimed = await request("/claim", "2", body);
  assert.equal(claimed.status, 200);
  assert.equal(claimed.headers.get("cache-control"), "no-store");
  assert.equal((await claimed.json()).data.claimed, true);
  const history = await request("/history?before=14", "2");
  assert.equal(history.status, 200);
  assert.deepEqual((await history.json()).data.items, []);
  assert.deepEqual(calls, [["claim", "2", body, key], ["history", "2", "14"]]);
});
