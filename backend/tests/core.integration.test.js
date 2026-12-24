import "../src/modules/auth/setupEnv.js";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import jwt from "jsonwebtoken";
import pool from "../src/config/db.js";
import { JWT_AUDIENCE, JWT_ISSUER } from "../src/config/auth.js";
import auth from "../src/modules/auth/auth.model.js";
import authService from "../src/modules/auth/auth.service.js";
import users from "../src/modules/users/user.model.js";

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
    SERVE_FRONTEND: "false",
    ADMIN_SCHEME_MANAGEMENT_ENABLED: "true", ADMIN_CATALOGUE_ENABLED: "true",
    PRICING_PREVIEWS_ENABLED: "true", REDIS_PASSWORD: "isolated-test-only",
  };
  t.after(() => { process.env = previous; });
  const counter = t.mock.method(auth, "incrementRateLimitCounter", async () => 1);
  const register = t.mock.method(auth, "registerCustomer", async () => ({ id: "8" }));
  const registrationToken = "a".repeat(43);

t.mock.method(authService, "register", async () => ({
  otpRequired: true,
  registrationToken,
  expiresIn: 300,
  resendAfter: 30,
  deliveryMode: "sms",
}));

t.mock.method(authService, "verifyRegistrationOtp", async ({ registrationToken: token, otp }) => {
  assert.equal(token, registrationToken);
  assert.equal(otp, "123456");

  return auth.registerCustomer({
    name: "Test Customer",
    email: "customer@example.test",
    mobile: "9876543210",
    passwordHash: "synthetic-test-password-hash",
    mobileVerified: true,
  });
});
  t.mock.method(auth, "getAdminAccess", async id => id === "1" ? "admin" : "customer");
  t.mock.method(auth, "isAdmin", async id => id === "1");
  t.mock.method(auth, "isUserActive", async id => id !== "3");
  t.mock.method(authService, "getCurrentUser", async id => ({ id, role_id: id === "1" ? 1 : 2 }));
  t.mock.method(users, "findUserForAuth", async id => ({ id, role_id: 2 }));
  const rollback = t.mock.fn();
  t.mock.method(pool, "getConnection", async () => ({
    beginTransaction() {}, rollback, release() {},
    async execute(sql, args) {
      if (sql.startsWith("SELECT GET_LOCK")) return [[{ acquired: 1 }]];
      if (sql.startsWith("SELECT RELEASE_LOCK")) return [[{ released: 1 }]];
      assert.match(sql, /^\s*(?:SELECT .*FROM login_logs|INSERT INTO login_logs)/s);
      return pool.execute(sql, args);
    },
  }));
  const queries = [];
const loginLogWrites = [];

t.mock.method(pool, "execute", async (sql, args) => {
  const query = { sql, args };

  if (/^\s*INSERT\s+INTO\s+(login_logs|admin_activity_logs)\b/i.test(sql)) {
  loginLogWrites.push(query);
  return [[]];
}

  queries.push(query);
    if (sql.startsWith("SELECT u.id FROM users") && args[0] === "4") return [[{ id: "4" }]];
    if (sql.startsWith("WITH report_rows")) {
      return [[{ total: 0, successful: 0, pending: 0, failed: 0, totalPaise: "0" }]];
    }
    if (sql.includes("AND request_id=? LIMIT 1") && args[0] === "2") {
      return [[{
        id: "7", user_id: "2", request_id: args[1], gateway_code: "SILVER_PG_5",
        status: "PENDING", payment_link: "private-link", currency: "INR",
        payable_amount_paise: "500", requested_amount_paise: "500",
        wallet_credit_paise: "500", cashback_paise: "0", reward_points: "0",
      }]];
    }
    if (sql.includes("FROM dmt_dev_unfunded_payouts") && args[0] === "9" && args[1] === "2") {
      return [[{ id: "9", requestId: "test-receipt", principalPaise: "500", feePaise: "20", status: "SUCCESS" }]];
    }
    if (sql.includes("FROM payouts") && args[0] === "9" && args[1] === "2") {
      return [[{ id: "9", amount_paise: "500", currency: "INR", status: "SUCCESS" }]];
    }
    if (sql.includes("SELECT u.name, u.email, u.mobile") && args[0] === "2") return [[{ schemeId: "1" }]];
    if (sql.includes("AS coinsCredited") && !sql.includes("AS transactionCount")) return [[{ coinsCredited: "123.5" }]];
    if (sql.includes("AS settlementPaise")) return [[{ balance: "5.00", settlementPaise: "0" }]];
    if (sql.includes("AS transactionCount")) return [[{ transactionCount: "0", monthTransactionCount: "0", cashback: "0", coinsCredited: "0" }]];
    if (sql.includes("AS payoutSpend")) return [[{ payoutSpend: "0", verificationSpend: "0", bbpsSpend: "0" }]];
    if (sql.includes("AS availablePaise")) return [[{ availablePaise: "500" }]];
    return [[]];
  });

  const { default: app } = await import("../src/app.js");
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
  for (const [method, path] of [
    ["GET", "/kyc/status"], ["GET", "/admin/account-summary"], ["GET", "/admin/catalogue/services/1/operators"],
    ["GET", "/admin/schemes/1/audit"], ["GET", "/admin/schemes/customers/2/resolution"],
    ["POST", "/admin/schemes/1/services"], ["POST", "/admin/schemes/1/versions/2/publish"],
    ["PUT", "/admin/schemes/customers/assignments"], ["PUT", "/admin/schemes/customers/2/assignment"],
    ["PUT", "/admin/schemes/1/versions/2/services/3/operators/4/pricing"],
    ["PATCH", "/admin/schemes/1"], ["POST", "/users/2/reset-password"],
    ["POST", "/auth/admin-account/password/verify"], ["GET", "/dmt/dev-payouts/9"],
  ]) await request(401, path, null, method);
  for (const [method, path] of [
    ["PUT", "/admin/schemes"], ["GET", "/admin/schemes/1/future"],
    ["GET", "/admin/catalogue/services/1/pay"], ["DELETE", "/users/2"],
    ["GET", "/users/2/status/extra"], ["POST", "/auth/register-now"], ["GET", "/future"],
  ]) await request(404, path, "1", method);
  const signup = {
    name: "Test Customer", email: "customer@example.test", mobile: "9876543210",
    password: "SyntheticTestOnly123!",
  };
await request(400, "/auth/register", null, "POST", {
  ...signup,
  role_id: 1,
});

const registration = await request(
  200,
  "/auth/register",
  null,
  "POST",
  signup
);

assert.equal(registration.data.otpRequired, true);
assert.equal(registration.data.registrationToken, registrationToken);

await request(
  201,
  "/auth/register/verify-otp",
  null,
  "POST",
  {
    registrationToken,
    otp: "123456",
  }
);

assert.equal(register.mock.callCount(), 1);

const [record] = register.mock.calls[0].arguments;

assert.ok(record.passwordHash);
assert.equal(record.passwordHash, "synthetic-test-password-hash");
assert.equal(Object.hasOwn(record, "password"), false);
assert.equal(record.mobileVerified, true);

assert.ok(counter.mock.callCount() > 0);
  await request(400, "/auth/change-password", "2", "POST", {});
  await request(400, "/auth/forgot-password", null, "POST", {});
  await request(400, "/auth/forgot-password/verify-otp", null, "POST", {});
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
  assert.equal(queries.at(-1).args.filter(value => value === "4").length, 3);
  assert.deepEqual(queries.at(-1).args.slice(-2), [10, 10]);
  await request(200, "/payments/transactions?offset=20", "2");
  assert.deepEqual(queries.at(-1).args, ["2", "2", "2", "2", 21, 20]);
  await request(400, "/payments/transactions?offset=-1", "2");
  await request(503, "/payments/callbacks/inspay");
  await request(404, "/admin/payments/silver-pg5/instant-funding", "1");
  await request(404, "/admin/payments/silver-pg5/instant-funding", "2");
  await request(200, "/payments/dashboard/overview", "2");
  await request(401, "/payments/customer/wallet-summary");
  await request(403, "/payments/customer/wallet-summary", "4");
  const summaryStart = queries.length;
  const wallet = await request(200, "/payments/customer/wallet-summary", "2");
  assert.deepEqual(wallet.data, { balance: "5.00", settlementBalance: "0.00", coinsCredited: "123.5" });
  const walletQueries = queries.slice(summaryStart);
  assert.equal(walletQueries.length, 3);
  assert.ok(walletQueries.every(({ sql }) => !sql.includes("AS transactionCount") && !sql.includes("AS payoutSpend")));
  await request(400, "/payments/customer/activity?kind=ledger&from=2026-02-30", "2");
  await request(403, "/payments/customer/activity?kind=ledger", "4");
  const ledger = await request(200, "/payments/customer/activity?kind=ledger&direction=in&source=bbps&from=2026-12-23&to=2026-12-23", "2");
  assert.deepEqual(ledger.data, { items: [], nextCursor: null });
  assert.deepEqual(queries.at(-1).args, ["2", "bbps", "2026-12-22 18:30:00", "2026-12-23 18:30:00"]);
  await request(200, "/payments/add-money/overview", "2");
  const invoice = await request(200, "/payments/" + reference, "2");
  assert.equal(invoice.data.payment_url, null);
  assert.equal(invoice.data.canVerify, false);
  assert.equal(invoice.data.canResumeCheckout, false);
  assert.deepEqual(queries.at(-1).args, ["2", reference]);
  const legacy = "PG5-test.order:001";
  await request(200, "/payments/" + encodeURIComponent(legacy), "2");
  assert.deepEqual(queries.at(-1).args, ["2", legacy]);
  await request(404, "/payments/" + encodeURIComponent(legacy), "4");
  await request(400, "/payments/invalid%2Freference", "2");
  await request(404, "/payments/" + reference, "4");
  await request(200, "/payments/payouts/9", "2");
  assert.deepEqual(queries.at(-1).args, ["9", "2"]);
  await request(404, "/payments/payouts/9", "4");
  const receipt = await request(200, "/dmt/dev-payouts/9", "2");
  assert.equal(receipt.data.totalDebit, "5.20");
  assert.equal(receipt.data.developmentUnfunded, true);
  assert.deepEqual(queries.at(-1).args, ["9", "2"]);
  assert.doesNotMatch(queries.at(-1).sql, /ciphertext|payload_hash/i);
  await request(400, "/dmt/dev-payouts/9", "4");
  await request(400, "/dmt/dev-payouts/18446744073709551615", "9007199254740993");
  assert.deepEqual(queries.at(-1).args, ["18446744073709551615", "9007199254740993"]);
  await request(403, "/dmt/dev-payouts/9", "1");
  assert.ok(
  loginLogWrites.length > 0,
  "Login logging should write to login_logs"
);

assert.ok(
  loginLogWrites.some(({ sql }) => /^\s*INSERT\s+INTO\s+login_logs\b/i.test(sql)),
  "Login logging should write to login_logs"
);

assert.ok(
  loginLogWrites.some(({ sql }) => /^\s*INSERT\s+INTO\s+admin_activity_logs\b/i.test(sql)),
  "Admin activity logging should write to admin_activity_logs"
);

for (const { sql } of queries) {
  assert.match(sql, /^\s*(SELECT\b|WITH report_rows)/i);
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|INSERT|CALL|REPLACE)\b/i);
}
  const count = queries.length;
  await request(404, "/admin/dmt-development-payouts/9/reconcile", "1", "POST", {});
  for (const path of ["/payments/add-money", "/payments/" + reference + "/refresh",
    "/payments/add-money/preview", "/admin/payments/silver-pg5/9/release-t1"]) {
    await request(404, path, path.startsWith("/admin/") ? "1" : "2", "POST", {});
  }
  await request(404, "/payments/add-money/gateways", "2");
  await request(503, "/payments/callbacks/silver-1", null, "POST", {});
  await request(400, "/admin/dmt-funded-payouts/9/reconcile", "1", "POST", {});
  await request(503, "/admin/kyc/9/approve", "1", "PATCH", {});
  await request(503, "/kyc/submit", "2", "POST", {});
  await request(503, "/kyc/pan/verify", "2", "POST", {});
  await request(503, "/kyc/digilocker/aadhaar/status", "2");
  await request(401, "/kyc/basic-details", null, "PUT", {});
  await request(401, "/kyc/aadhaar/details");
  assert.equal(queries.length, count);
  for (const path of ["/pricing/quotes", "/pricing/quotes/1/accept",
    "/dmt/payout-pay", "/dmt/payout-quotes", "/dmt/verification-requests", "/dmt/verification-decisions"]) {
    const before = queries.length;
    const result = await request(403, path, "2", "POST", {});
    assert.equal(result.code, "FINANCIAL_KYC_REQUIRED");
    assert.deepEqual(result.errors, [{ reason: "REVIEW_REQUIRED" }]);
    assert.equal(queries.length, before + 1);
    assert.match(queries.at(-1).sql, /JOIN kyc_status_history/);
    assert.equal(queries.at(-1).args[0], "2");
  }
});
