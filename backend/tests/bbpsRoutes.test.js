import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import pool from "../src/config/db.js";
import { verifiedKycRows } from "../src/modules/kyc/productionKyc.fixture.js";
import express from "express";
import jwt from "jsonwebtoken";
import "../src/modules/auth/setupEnv.js";
import authService from "../src/modules/auth/auth.service.js";
import { getAuthConfig, JWT_AUDIENCE, JWT_ISSUER } from "../src/config/auth.js";
import { errorHandler, notFound } from "../src/middlewares/error.middleware.js";
import { createBbpsRouter } from "../src/modules/payments/credit-card-bill-2/bbps.routes.js";
import { resolveBbpsPricing } from "../src/modules/payments/credit-card-bill-2/bbps.repository.js";
import model from "../src/modules/scheme-management/schemeManagement.model.js";
import pricingModel from "../src/modules/scheme-management/schemePricing.model.js";

test("BBPS HTTP reads are authenticated, KYC-gated and no-store; payment routes pass owner and idempotency key", async (t) => {
  t.mock.method(pool, "execute", async sql => {
    if (sql.includes("SELECT decision.reason")) return [[{ review: null }]];
    assert.match(sql, /SELECT v.verification_type/);
    return verifiedKycRows();
  });
  t.mock.method(authService, "getCurrentUser", async (id) => ({
    role_id: id === "1" ? 1 : 2,
    kyc: { status: id === "3" ? "pending" : "approved" },
  }));
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use(
    "/api/bbps",
    createBbpsRouter({
      paymentService: {
        async pay(id, body, key) {
          calls.push(["pay", id, body, key]);
          return { status: "PENDING" };
        },
        async readOrder(id, orderId, options) {
          calls.push(["order", id, orderId, options]);
          return { status: "PENDING" };
        },
      },
      service: {
        async listOperators(id) {
          calls.push(["list", id]);
          return { operators: [] };
        },
        async quoteAmount(id, body) {
          calls.push(["quote", id, body]);
          return { quote: { billAmount: body.amount } };
        },
        async fetchBill(id, body) {
          calls.push(["fetch", id, body]);
          return { paymentAvailable: false };
        },
      },
    }),
  );
  app.use(notFound);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}/api/bbps`;
  function request(path, id, body, key) {
    const token =
      id &&
      jwt.sign({ sub: id, ver: 0 }, getAuthConfig().secret, {
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        expiresIn: "1h",
      });
    return fetch(root + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(key ? { "Idempotency-Key": key } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  assert.equal((await request("/operators")).status, 401);
  assert.equal((await request("/operators", "1")).status, 403);
  assert.equal((await request("/operators", "3")).status, 403);
  assert.deepEqual(calls, []);
  const operators = await request("/operators", "2");
  assert.equal(operators.status, 200);
  assert.equal(operators.headers.get("Cache-Control"), "no-store");
  assert.deepEqual((await operators.json()).data, { operators: [] });
  const body = { opcode: "TEST", mobile: "9999999999", card: "0012" };
  const bill = await request("/bill-fetch", "2", body);
  assert.equal(bill.status, 200);
  assert.equal((await bill.json()).data.paymentAvailable, false);
  const quoteBody = { enquiryId: "test", amount: "100.00" };
  assert.equal((await request("/quote", "3", quoteBody)).status, 403);
  assert.equal((await request("/quote", "2", quoteBody)).status, 200);
  assert.equal((await request("/bill-pay", "3", {})).status, 403);
  assert.equal((await request("/bill-pay", "2", {}, "test-key-1")).status, 200);
  assert.equal((await request("/orders/test", "1")).status, 403);
  assert.equal((await request("/orders/test", "2")).status, 200);
  assert.equal((await request("/orders/test/status", "2", {})).status, 200);
  assert.deepEqual(calls, [
    ["list", "2"],
    ["fetch", "2", body],
    ["quote", "2", quoteBody],
    ["pay", "2", {}, "test-key-1"],
    ["order", "2", "test", undefined],
    ["order", "2", "test", { refresh: true }],
  ]);
});

test("published BBPS resolver uses the customer scheme, explicit live status and mapped pricing", async (t) => {
  const connection = {
    async execute(sql, params) {
      if (sql.includes("FROM users AS u")) {
        assert.deepEqual(params, ["10"]);
        return [[{ userId: "10", assignedSchemeId: "5", assignedStatus: 1 }]];
      }
      assert.match(sql, /v.status='published'/);
      assert.match(sql, /JOIN scheme_service_availability live/);
      assert.deepEqual(params, ["BBPS", "5"]);
      return [
        [{ versionId: "7", serviceId: "9", serviceStatus: currentStatus }],
      ];
    },
  };
  let currentStatus = 0;
  t.mock.method(model, "transaction", (work, options) => {
    assert.equal(options.consistentSnapshot, true);
    return work(connection);
  });
  const operators = t.mock.method(
    pricingModel,
    "listOperators",
    async (versionId, serviceId, options) => {
      assert.deepEqual(
        [versionId, serviceId, options.connection],
        ["7", "9", connection],
      );
      return [
        {
          id: "12",
          code: "CREDIT_CARD",
          approved: true,
          pricing: {
            charge: { type: "flat", value: "11.8" },
            cashback: { type: "disabled" },
            commission: { type: "disabled" },
            instantCharge: null,
            coinsMultiplier: "0.5",
          },
        },
      ];
    },
  );
  await assert.rejects(resolveBbpsPricing("10"), {
    code: "BBPS_SCHEME_INACTIVE",
  });
  assert.equal(operators.mock.callCount(), 0);
  currentStatus = 1;
  const resolved = await resolveBbpsPricing("10");
  assert.deepEqual(
    [resolved.schemeId, resolved.versionId, resolved.operatorId],
    ["5", "7", "12"],
  );
  assert.equal(resolved.pricing.charge.type, "flat");
});

test("admin BBPS actions require active admin and never accept amount or status overrides", async (t) => {
  const { default: authModel } = await import("../src/modules/auth/auth.model.js");
  const { createAdminReportsRouter } = await import("../src/modules/payments/reports/adminReports.routes.js");
  t.mock.method(authModel, "getAdminAccess", async id => id === "1" ? "admin" : id === "2" ? "active" : "inactive");
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api/admin/reports", createAdminReportsRouter({
    bbps: {
      async refreshAdminOrder(id) { calls.push(["check", id]); return { orderId: id, status: "PENDING" }; },
      async refundAdminOrder(admin, id) { calls.push(["refund", admin, id]); return { orderId: id, status: "REFUNDED" }; },
    },
  }));
  app.use(notFound);
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const orderId = "12345678-1234-4123-8123-123456789def";
  async function post(action, id, body = {}) {
    const token = id && jwt.sign({ sub: id, ver: 0 }, getAuthConfig().secret, {
      issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: "1h",
    });
    return fetch(`http://127.0.0.1:${server.address().port}/api/admin/reports/bbps/${orderId}/${action}`, {
      method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify(body),
    });
  }
  assert.equal((await post("refund")).status, 401);
  assert.equal((await post("refund", "2")).status, 403);
  assert.equal((await post("refund", "3")).status, 401);
  assert.equal((await post("refund", "1", { amount: "1.00" })).status, 400);
  assert.equal((await post("status", "1", { status: "FAILED" })).status, 400);
  assert.deepEqual(calls, []);
  const checked = await post("status", "1");
  assert.equal(checked.status, 200);
  assert.equal(checked.headers.get("cache-control"), "no-store");
  assert.equal((await checked.json()).data.status, "PENDING");
  assert.equal((await post("refund", "1")).status, 200);
  assert.deepEqual(calls, [["check", orderId], ["refund", "1", orderId]]);
});
