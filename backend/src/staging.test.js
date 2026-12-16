import "./modules/auth/setupEnv.js";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { stagingEnabled, stagingAccess, checkKycStartup } from "./staging.js";
import { financialWorkers } from "./server.js";

const production = { APP_ENV: "production", NODE_ENV: "production" };
const hosted = { ...production, PAYTEAM_STAGING_MODE: "true" };

test("staging vetoes both worker paths even if execution flags change after startup", () => {
  const enabled = { NIXASOFT_DMT_PAYOUT_ENABLED: "true" };
  const off = { settlement: false, payout: false };
  assert.deepEqual(financialWorkers(true, true, enabled), off);
  assert.deepEqual(financialWorkers(false, false, {}), off);
  assert.deepEqual(financialWorkers(false, true, enabled), { settlement: true, payout: true });
  for (const environment of ["test", "development"]) {
    assert.equal(stagingEnabled({ APP_ENV: environment, NODE_ENV: environment }), false);
  }
});

test("only explicit restricted staging permits development records", async () => {
  assert.equal(stagingEnabled({}), false);
  assert.equal(stagingEnabled(hosted), true);
  let checked = 0;
  const model = {
    async assertSessionSchema() { checked++; },
    async assertNoDevelopmentUnverifiedRecords() { throw new Error("blocked"); },
  };
  for (const env of [production, { ...production, PAYTEAM_STAGING_MODE: "false" }]) {
    await assert.rejects(checkKycStartup(model, stagingEnabled(env)), /blocked/);
  }
  await checkKycStartup(model, stagingEnabled(hosted));
  assert.equal(checked, 3);
  model.assertSessionSchema = async () => { throw new Error("schema"); };
  await assert.rejects(checkKycStartup(model, true), /schema/);
});

test("reject ambiguous environments and staging with live integrations", () => {
  for (const mode of ["1", "TRUE", "", "false "]) {
    assert.throws(() => stagingEnabled({ ...production, PAYTEAM_STAGING_MODE: mode }));
  }
  for (const env of ["development", "test", undefined]) {
    assert.throws(() => stagingEnabled({ ...hosted, APP_ENV: env, NODE_ENV: env }));
  }
  for (const key of [
    "PAYTEAM_LIVE_KYC_ENABLED", "IDTO_SKIP_XML_SIGNATURE_VERIFICATION",
    "PAYTEAM_PAYIN_ROUTES_ENABLED", "PAYTEAM_SILVER_PG5_ROUTES_ENABLED",
    "PAYTEAM_PG1_CALLBACK_PRICING", "NIXASOFT_DMT_PAYOUT_ENABLED",
    "NIXASOFT_DMT_VERIFICATION_ENABLED", "DMT_DEV_UNFUNDED_PAYOUT_ENABLED",
    "DMT_DEV_VERIFICATION_FEE_WAIVER", "NIXASOFT_PREMIUM_PG3_ENABLED",
    ...[1, 2, 3, 5].map(id => "NIXASOFT_SILVER_PG_" + id + "_ENABLED"),
  ]) {
    assert.throws(() => stagingEnabled({ ...hosted, [key]: "true" }), new RegExp(key));
    assert.equal(stagingEnabled({ ...hosted, [key]: "false" }), true);
  }
});

test("staging permits reviewed methods and paths only", async t => {
  const app = express();
  app.use("/api", stagingAccess);
  app.use((_req, res) => res.sendStatus(204));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (method, path) =>
    fetch("http://127.0.0.1:" + server.address().port + path, { method });
  for (const path of ["/", "/admin", "/api/health", "/api/users/2",
    "/api/auth/me", "/api/admin/account-summary", "/api/admin/schemes?page=1"]) {
    assert.equal((await request("GET", path)).status, 204, path);
  }
  for (const action of ["login", "login/verify-otp", "login/resend-otp", "activity", "logout"]) {
    assert.equal((await request("POST", "/api/auth/" + action)).status, 204);
  }
  const uuid = "01234567-89ab-4cde-8012-3456789abcde";
  const service = "/admin/schemes/1/services/" + uuid;
  const version = "/admin/schemes/1/versions/2";
  for (const [method, routes] of Object.entries({
    GET: ["/users?search=a", "/kyc/status", "/admin/catalogue/services/1/operators",
      "/admin/catalogue/operators", "/admin/schemes/assignment-options",
      "/admin/schemes/1/audit", "/admin/schemes/1/customers", service,
      "/admin/schemes/customers/2/resolution", "/admin/schemes/customers/2/assignment-history",
      version + "/publication-review", version + "/services/1/operators",
      "/payments/dashboard/overview", "/payments/customer/activity", "/payments/add-money/overview",
      "/payments/transactions?offset=20", "/payments/" + uuid, "/payments/payouts/1",
      "/admin/reports/all", "/customer/reports/pg", "/admin/dmt-payouts/reconciliation-queue",
      "/admin/payments/silver-pg5/instant-funding"],
    HEAD: ["/health", "/admin/business-performance/"],
    POST: ["/auth/register", "/auth/forgot-password", "/auth/reset-password", "/auth/change-password",
      ...["profile", "password"].flatMap(purpose => ["request", "resend", "verify"].map(
        action => "/auth/admin-account/" + purpose + "/" + action)),
      "/users/2/reset-password", "/admin/schemes", "/admin/schemes/1/services",
      service + "/operators", service + "/draft", "/admin/schemes/1/activate",
      "/admin/schemes/1/deactivate", "/admin/schemes/1/versions", version + "/clone",
      version + "/publish", "/pricing/preview", "/admin/schemes/pricing/preview",
      "/admin/schemes/customers/2/add-money-calculation"],
    PATCH: ["/users/2", "/users/2/status", "/admin/schemes/1"],
    PUT: ["/admin/schemes/1/default", "/admin/schemes/customers/assignments",
      "/admin/schemes/customers/2/assignment", service + "/availability", service + "/pricing-draft",
      version + "/services/3", version + "/services/3/operators/4/pricing", version + "/add-money/ADD_MONEY"],
  })) {
    for (const path of routes) {
      assert.equal((await request(method, "/api" + path)).status, 204, method + " " + path);
    }
  }
  for (const path of ["/api/payments/callbacks/pg1", "/api/dmt", "/API/dmt/transfer",
    "/api/kyc/digilocker/callback", "/api/admin/kyc/review",
    "/api/admin/dmt-funded-payouts/1/reconcile", "/api/admin/payments/silver-pg5",
    "/api/payments/callbacks/silver-1", "/api/payments/add-money", "/api/payments/" + uuid + "/refresh", "/api/pricing/quotes",
    "/api/admin/payments/silver-pg5/1/release-t1", "/api/admin/payments/silver-pg5/instant-funding/deposit",
    "/api/dmt/verification-requests", "/api/dmt/verification-decisions", "/api/dmt/payout-pay",
    "/api/admin/dmt-development-payouts/1/reconcile", "/api/dmt/dev-payouts/1",
    "/api/kyc/submit", "/api/kyc/bank-details/verify", "/api/kyc/digilocker/aadhaar/status",
    "/api/users/2/wallet", "/api/users/2/status/extra", "/api/users/2%2Fstatus",
    "/api/admin/schemes/1/future", "/api/admin/catalogue/services/1/pay",
    "/api/customer/reports/all-extra", "/api/admin/reports/new", "/api/administrator/schemes",
    "/api/auth/register-now", "/api/future"]) {
    for (const method of ["POST", "GET", "PATCH", "PUT", "DELETE"]) {
      const response = await request(method, path);
      assert.equal(response.status, 403, path);
      assert.equal((await response.json()).code, "STAGING_RESTRICTED");
    }
  }
  for (const [method, path] of [["GET", "/auth/register"], ["POST", "/payments/transactions"],
    ["DELETE", "/users/2"], ["PUT", "/admin/schemes"], ["POST", "/admin/payments/silver-pg5/instant-funding"]]) {
    assert.equal((await request(method, "/api" + path)).status, 403);
  }
});

test("disabled hosted catalogue, schemes and pricing mounts remain absent", async t => {
  const previous = process.env;
  process.env = {
    ...previous, ...hosted, SERVE_FRONTEND: "false", REDIS_PASSWORD: "isolated-test-only",
    ADMIN_CATALOGUE_ENABLED: "false", ADMIN_SCHEME_MANAGEMENT_ENABLED: "false",
    PRICING_PREVIEWS_ENABLED: "false",
  };
  t.after(() => { process.env = previous; });
  const { default: app, staging } = await import("./app.js");
  assert.equal(staging, true);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const [method, path] of [["GET", "/admin/catalogue/operators"],
    ["GET", "/admin/schemes"], ["POST", "/pricing/preview"]]) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, { method });
    assert.equal(response.status, 404, path);
  }
});
