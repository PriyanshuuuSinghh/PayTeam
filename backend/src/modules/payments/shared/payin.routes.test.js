import "../../auth/setupEnv.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import jwt from "jsonwebtoken";
import authModel from "../../auth/auth.model.js";
import {
  getAuthConfig,
  JWT_ISSUER,
  JWT_AUDIENCE,
} from "../../../config/auth.js";
import { errorHandler } from "../../../middlewares/error.middleware.js";
import { createSilverPg5Router, createPg5Throttle } from "./payin.routes.js";

test("PG5 routes require JWT, accept amount and settlement type, and use owner-scoped verification", async () => {
  const calls = [];
  const fingerprint = "a".repeat(64);
  const service = {
    async preview(input) {
      calls.push(["preview", input]);
      return { pricingFingerprint: fingerprint };
    },
    async overview(input) {
      calls.push(["overview", input]);
      return { balance: "0.00", transactions: [] };
    },
    async initiate(input) {
      calls.push(["initiate", input]);
      return {
        status: "PENDING",
        replayed: calls.filter((x) => x[0] === "initiate").length > 1,
      };
    },
    async getStatus(input) {
      calls.push(["get", input]);
      return { status: "PENDING" };
    },
    async refresh(input) {
      calls.push(["refresh", input]);
      return { status: "SUCCESS" };
    },
  };
  const oldActive = authModel.isUserActive;
  authModel.isUserActive = async () => true;
  const app = express();
  app.use(express.json());
  app.use(
    "/api/payments",
    createSilverPg5Router({ service, throttle: async () => {} }),
  );
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/payments`;
    const token = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
      subject: "52",
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      expiresIn: "5m",
    });
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "test-pg5-key",
    };
    const send = (path, body, h = headers) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: h,
        body: JSON.stringify(body),
      });
    assert.equal(
      (
        await send(
          "/add-money",
          { amount: "100.00" },
          { "Content-Type": "application/json" },
        )
      ).status,
      401,
    );
    assert.equal(
      (await send("/add-money", { amount: "100.00", userId: "99" })).status,
      400,
    );
    assert.equal((await send("/add-money", { amount: 100 })).status, 400);
    assert.equal(calls.length, 0);
    assert.equal((await send("/add-money", { amount: "100.00" })).status, 400);
    assert.equal(
      (await send("/add-money/preview", { amount: "100.00" })).status,
      400,
    );
    assert.equal(
      (
        await send("/add-money/preview", {
          amount: "101.00",
          settlementType: "T_PLUS_1",
        })
      ).status,
      200,
    );
    assert.equal(
      (await fetch(`${base}/add-money/overview`, { headers })).status,
      200,
    );
    const created = await send("/add-money", {
      amount: "101.00",
      settlementType: "T_PLUS_1",
      pricingFingerprint: fingerprint,
    });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("cache-control"), "no-store");
    assert.equal((await created.json()).data.status, "PENDING");
    assert.equal(
      (
        await send("/add-money", {
          amount: "101.00",
          settlementType: "T_PLUS_1",
          pricingFingerprint: fingerprint,
        })
      ).status,
      200,
    );
    assert.equal((await fetch(`${base}/pg5-order-1`, { headers })).status, 200);
    assert.equal(
      (await send("/pg5-order-1/refresh", { amount: "1.00" })).status,
      400,
    );
    assert.equal((await send("/pg5-order-1/refresh", {})).status, 200);
    assert.equal(
      (await send("/callbacks/nixasoft", { status: "SUCCESS" })).status,
      404,
    );
    assert.deepEqual(calls, [
      [
        "preview",
        { userId: "52", amount: "101.00", settlementType: "T_PLUS_1" },
      ],
      ["overview", { userId: "52" }],
      [
        "initiate",
        {
          userId: "52",
          amount: "101.00",
          settlementType: "T_PLUS_1",
          idempotencyKey: "test-pg5-key",
          pricingFingerprint: fingerprint,
        },
      ],
      [
        "initiate",
        {
          userId: "52",
          amount: "101.00",
          settlementType: "T_PLUS_1",
          idempotencyKey: "test-pg5-key",
          pricingFingerprint: fingerprint,
        },
      ],
      ["get", { userId: "52", requestId: "pg5-order-1" }],
      ["refresh", { userId: "52", requestId: "pg5-order-1" }],
    ]);
  } finally {
    authModel.isUserActive = oldActive;
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("PG5 throttle uses atomic Redis cooldowns and fails closed", async () => {
  const calls = [],
    seen = new Set();
  const throttle = createPg5Throttle({
    getPrefix: () => "payteam:test",
    getClient: async () => ({
      async set(key, value, options) {
        calls.push([key, value, options]);
        if (seen.has(key)) return null;
        seen.add(key);
        return "OK";
      },
    }),
  });
  await throttle("52", "initiate");
  await assert.rejects(throttle("52", "initiate"), { statusCode: 429 });
  await throttle("52", "refresh");
  await throttle("99", "refresh");
  assert.deepEqual(calls[0], [
    "payteam:test:pg5:cooldown:initiate:52",
    "1",
    { NX: true, EX: 3 },
  ]);
  assert.equal(calls[2][2].EX, 10);
  const broken = createPg5Throttle({
    getClient: async () => {
      throw Error("secret detail");
    },
  });
  await assert.rejects(broken("52", "refresh"), {
    statusCode: 503,
    code: "PG5_UNAVAILABLE",
  });
});
