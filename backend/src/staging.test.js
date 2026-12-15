import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { stagingEnabled, stagingAccess, checkKycStartup } from "./staging.js";

const production = { APP_ENV: "production", NODE_ENV: "production" };
const hosted = { ...production, PAYTEAM_STAGING_MODE: "true" };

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

test("staging allows session requests and dashboard reads, denies other operations by default", async t => {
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
  for (const path of ["/api/payments/callbacks/pg1", "/api/dmt", "/API/dmt/transfer",
    "/api/kyc/digilocker/callback", "/api/admin/kyc/review",
    "/api/admin/dmt-funded-payouts/1/reconcile", "/api/admin/payments/silver-pg5",
    "/api/auth/register", "/api/future"]) {
    for (const method of ["POST", "GET"]) {
      const response = await request(method, path);
      assert.equal(response.status, 403, path);
      assert.equal((await response.json()).code, "STAGING_RESTRICTED");
    }
  }
  assert.equal((await request("PATCH", "/api/users/2")).status, 403);
  assert.equal((await request("POST", "/api/admin/schemes")).status, 403);
});
