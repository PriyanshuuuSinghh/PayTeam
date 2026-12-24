import "../src/modules/auth/setupEnv.js";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { checkStartup } from "../src/server.js";
import { createDigilockerModel } from "../src/modules/kyc/document-verification/digilocker/digilocker.model.js";
import { assertVerificationBilling } from "../src/modules/payments/payout/beneficiaries/verification/dmtVerificationBilling.js";
import { readLiveKycConfig } from "../src/modules/kyc/liveKycConfig.js";

const production = { APP_ENV: "production", NODE_ENV: "production" };
const off = { settlement: false, payout: false };
const payin = { ...production, PAYTEAM_PAYIN_ROUTES_ENABLED: "true" };
const payout = { ...production, NIXASOFT_DMT_PAYOUT_ENABLED: "true" };

function fixture({ evidence = 0, agreements = 0, jobs = false } = {}) {
  const queries = [];
  const db = {
    async execute(sql) {
      queries.push(sql);
      if (sql.includes("LIMIT 0")) return [[]];
      if (sql.includes("development_unverified_count")) return [[{ development_unverified_count: evidence }]];
      if (sql.includes("development_agreement_count")) return [[{ development_agreement_count: agreements }]];
      if (sql.includes("payment_transactions")) return [jobs ? [
        { status: "PENDING" }, { status: "INITIATED" },
        { status: "SUCCESS", provider_response: { settlementStatus: "AWAITING_RELEASE" } },
      ] : []];
      if (sql.includes("payout_dispatch_outbox")) return [jobs ?
        ["READY", "LEASED", "SUBMITTING", "UNCERTAIN"].map(state => ({ state })) : []];
      throw new Error("Unexpected query");
    },
  };
  const model = createDigilockerModel({ dbPool: db, env: production });
  return { model, db, queries };
}

for (const data of [{ evidence: 1 }, { agreements: 1 }]) {
  test("production core starts with historical " + Object.keys(data)[0] + " and workers stay off", async () => {
    const { model, db, queries } = fixture(data);
    assert.deepEqual(await checkStartup(model, db, production), off);
    assert.match(queries[0], /kyc_digilocker_sessions/);
    assert.match(queries[1], /agreement_acceptances/);
    assert.ok(queries.every(sql => sql.includes("LIMIT 0")));
    assert.deepEqual(await checkStartup(model, db, payin), { ...off, settlement: true });
    assert.ok(queries.every(sql => sql.includes("LIMIT 0")));
    assert.deepEqual(await checkStartup(model, db, payout), { ...off, payout: true });
    assert.deepEqual(await checkStartup(model, db, { ...payin, ...payout }), { settlement: true, payout: true });
    assert.ok(queries.every(sql => sql.includes("LIMIT 0")));
  });
}

test("production workers start with outstanding jobs and validate schemas without scanning backlogs", async () => {
  const { model, db } = fixture();
  assert.deepEqual(await checkStartup(model, db, payin), { ...off, settlement: true });
  assert.deepEqual(await checkStartup(model, db, payout), { ...off, payout: true });
  const pending = fixture({ jobs: true });
  assert.deepEqual(await checkStartup(pending.model, pending.db, production), off);
  assert.ok(!pending.queries.some(sql => sql.includes("payment_transactions")));
  for (const env of [payin, { ...production, PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "true" }])
    assert.deepEqual(await checkStartup(pending.model, pending.db, env), { ...off, settlement: true });
  assert.ok(pending.queries.every(sql => sql.includes("LIMIT 0")));
  assert.ok(pending.queries.some(sql => sql.includes("payment_transactions")));
  assert.deepEqual(await checkStartup(pending.model, pending.db, payout), { ...off, payout: true });
  assert.ok(pending.queries.some(sql => sql.includes("payout_dispatch_outbox")));
  assert.ok(pending.queries.every(sql => sql.includes("LIMIT 0")));
  const execute = pending.db.execute;
  pending.db.execute = sql => {
    if (sql.includes("payout_dispatch_outbox")) throw new Error("missing payout schema");
    return execute(sql);
  };
  await assert.rejects(checkStartup(pending.model, pending.db, payout), /missing payout schema/);
  for (const mode of ["development", "test"]) {
    const env = { APP_ENV: mode, NODE_ENV: mode };
    assert.deepEqual(await checkStartup(model, db, env), off);
    assert.deepEqual(await checkStartup(model, db, { ...env, PAYTEAM_PAYIN_ROUTES_ENABLED: "true" }),
      { settlement: true, payout: false });
  }
});

test("schema failures and development-only production settings fail closed", async () => {
  const { model, db } = fixture();
  db.execute = async () => { throw new Error("schema"); };
  await assert.rejects(checkStartup(model, db, production), /schema/);
  assert.throws(() => assertVerificationBilling({ ...production, DMT_DEV_VERIFICATION_FEE_WAIVER: "true" }));
  assert.throws(() => readLiveKycConfig({ ...production, PAYTEAM_LIVE_KYC_ENABLED: "true" }));
});

test("disabled hosted catalogue, schemes and pricing mounts remain absent", async t => {
  const previous = process.env;
  process.env = {
    ...previous, ...production, SERVE_FRONTEND: "false", REDIS_PASSWORD: "isolated-test-only",
    ADMIN_CATALOGUE_ENABLED: "false", ADMIN_SCHEME_MANAGEMENT_ENABLED: "false",
    PRICING_PREVIEWS_ENABLED: "false",
  };
  t.after(() => { process.env = previous; });
  const { default: app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const [method, path] of [["GET", "/admin/catalogue/operators"],
    ["GET", "/admin/schemes"], ["POST", "/pricing/preview"]]) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, { method });
    assert.equal(response.status, 404, path);
  }
});
