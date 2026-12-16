import "./modules/auth/setupEnv.js";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import jwt from "jsonwebtoken";
import pool from "./config/db.js";
import { JWT_AUDIENCE, JWT_ISSUER } from "./config/auth.js";
import auth from "./modules/auth/auth.model.js";
import authService from "./modules/auth/auth.service.js";
import users from "./modules/users/user.model.js";

const reference = "01234567-89ab-4cde-8012-3456789abcde";

function bearer(subject) {
  return "Bearer " + jwt.sign({ ver: 0 }, process.env.JWT_SECRET, {
    subject, issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: "1m",
  });
}

test("hosted Express routes retain authentication, ownership and validation", async t => {
  // Load config under the isolated test bootstrap before exercising production
  // route selection. Never start the server, workers or external connections.
  const previous = process.env;
  process.env = {
    ...previous, NODE_ENV: "production", APP_ENV: "production",
    PAYTEAM_STAGING_MODE: "true", SERVE_FRONTEND: "false",
    ADMIN_SCHEME_MANAGEMENT_ENABLED: "true", ADMIN_CATALOGUE_ENABLED: "true",
    PRICING_PREVIEWS_ENABLED: "true", REDIS_PASSWORD: "isolated-test-only",
  };
  t.after(() => { process.env = previous; });
  const counter = t.mock.method(auth, "incrementRateLimitCounter", async () => 1);
  const register = t.mock.method(auth, "registerCustomer", async () => ({ id: "8" }));
  t.mock.method(auth, "getAdminAccess", async id => id === "1" ? "admin" : "customer");
  t.mock.method(auth, "isUserActive", async id => id !== "3");
  t.mock.method(authService, "getCurrentUser", async id => ({ id, role_id: 2 }));
  t.mock.method(users, "findUserForAuth", async id => ({ id, role_id: 2 }));
  const rollback = t.mock.fn();
  t.mock.method(pool, "getConnection", async () => ({
    beginTransaction() {}, rollback, release() {},
  }));
  const queries = [];
  t.mock.method(pool, "execute", async (sql, args) => {
    queries.push({ sql, args });
    if (sql.startsWith("SELECT u.id FROM users") && args[0] === "4") return [[{ id: "4" }]];
    if (sql.startsWith("WITH report_rows")) {
      return [[{ total: 0, successful: 0, pending: 0, failed: 0, totalPaise: "0" }]];
    }
    if (sql.includes("AND request_id=? LIMIT 1") && args[0] === "2") {
      return [[{
        id: "7", user_id: "2", request_id: reference, gateway_code: "SILVER_PG_5",
        status: "PENDING", payment_link: "private-link", currency: "INR",
        payable_amount_paise: "500", requested_amount_paise: "500",
        wallet_credit_paise: "500", cashback_paise: "0", reward_points: "0",
      }]];
    }
    if (sql.includes("FROM payouts") && args[0] === "9" && args[1] === "2") {
      return [[{ id: "9", amount_paise: "500", currency: "INR", status: "SUCCESS" }]];
    }
    if (sql.includes("AS settlementPaise")) return [[{ balance: "5.00", settlementPaise: "0" }]];
    if (sql.includes("AS transactionCount")) return [[{ transactionCount: "0", cashback: "0", coinsCredited: "0" }]];
    if (sql.includes("AS payoutSpend")) return [[{ payoutSpend: "0", verificationSpend: "0" }]];
    if (sql.includes("AS availablePaise")) return [[{ availablePaise: "500" }]];
    return [[]];
  });

  const { default: app, staging } = await import("./app.js");
  assert.equal(staging, true);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function request(status, path, id, method = "GET", body, headers = {}) {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, {
      method, headers: {
        "Content-Type": "application/json", ...(id && { Authorization: bearer(id) }), ...headers,
      }, body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, method + " " + path + " " + result.message);
    return result;
  }
  await request(200, "/health");
  const signup = {
    name: "Test Customer", email: "customer@example.test", mobile: "9876543210",
    password: "SyntheticTestOnly123!",
  };
  await request(400, "/auth/register", null, "POST", { ...signup, role_id: 1 });
  await request(201, "/auth/register", null, "POST", signup);
  assert.equal(register.mock.callCount(), 1);
  const [record] = register.mock.calls[0].arguments;
  assert.ok(record.passwordHash && record.passwordHash !== signup.password);
  assert.equal(Object.hasOwn(record, "password"), false);
  assert.ok(counter.mock.callCount() > 0);
  await request(400, "/auth/change-password", "2", "POST", {});
  await request(400, "/auth/forgot-password", null, "POST", {});
  await request(400, "/auth/reset-password", null, "POST", {});
  await request(401, "/users");
  await request(401, "/payments/transactions", null, "GET", undefined, { Authorization: "Bearer invalid" });
  await request(401, "/payments/add-money/overview", "3");
  await request(403, "/admin/platform-health", "2");
  await request(200, "/admin/platform-health", "1");
  await request(403, "/admin/catalogue/operators", "2");
  await request(403, "/admin/schemes", "2", "POST", {});
  await request(400, "/admin/schemes", "1", "POST", {});
  await request(400, "/admin/schemes/pricing/preview", "1", "POST", {});
  await request(403, "/auth/admin-account/profile/request", "2", "POST", {});
  await request(400, "/pricing/preview", "2", "POST", {});
  await request(400, "/users/7/status", "1", "PATCH", { status: "unknown" });
  await request(403, "/users/7", "2", "PATCH", { name: "Another Person" });
  assert.equal(rollback.mock.callCount(), 1);
  const csrf = await request(403, "/users/7", null, "PATCH", {}, {
    Cookie: "__Host-payteam_session=" + "a".repeat(43),
  });
  assert.equal(csrf.code, "CSRF_REJECTED");
  await request(403, "/admin/reports/all", "2");
  await request(400, "/admin/reports/all", "1");
  await request(403, "/customer/reports/pg?from=2026-01-01&to=2026-01-02", "2");
  assert.deepEqual(queries.at(-1).args, ["2"]);
  const report = "/reports/all?from=2026-01-01&to=2026-01-02&page=2";
  await request(200, "/admin" + report, "1");
  await request(200, "/customer" + report, "4");
  assert.equal(queries.at(-1).args.filter(value => value === "4").length, 2);
  assert.deepEqual(queries.at(-1).args.slice(-2), [10, 10]);
  await request(200, "/payments/transactions?offset=20", "2");
  assert.deepEqual(queries.at(-1).args, ["2", "2", "2", 21, 20]);
  await request(400, "/payments/transactions?offset=-1", "2");
  await request(200, "/admin/payments/silver-pg5/instant-funding", "1");
  await request(403, "/admin/payments/silver-pg5/instant-funding", "2");
  await request(200, "/payments/dashboard/overview", "2");
  await request(200, "/payments/add-money/overview", "2");
  const invoice = await request(200, "/payments/" + reference, "2");
  assert.equal(invoice.data.payment_url, null);
  assert.deepEqual(queries.at(-1).args, ["2", reference]);
  await request(404, "/payments/" + reference, "4");
  await request(200, "/payments/payouts/9", "2");
  assert.deepEqual(queries.at(-1).args, ["9", "2"]);
  await request(404, "/payments/payouts/9", "4");
  for (const { sql } of queries) {
    assert.match(sql, /^\s*(SELECT\b|WITH report_rows)/i);
    assert.doesNotMatch(sql, /\b(UPDATE|DELETE|INSERT|CALL|REPLACE)\b/i);
  }
  const count = queries.length;
  for (const path of ["/payments/add-money", "/payments/" + reference + "/refresh",
    "/dmt/payout-pay", "/dmt/verification-requests", "/kyc/pan/verify",
    "/admin/payments/silver-pg5/9/release-t1", "/admin/dmt-funded-payouts/9/reconcile"]) {
    assert.equal((await request(403, path, "1", "POST", {})).code, "STAGING_RESTRICTED");
  }
  assert.equal(queries.length, count);
});
