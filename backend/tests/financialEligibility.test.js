import "../src/modules/auth/setupEnv.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { productionEnv, documentFixture } from "../src/modules/kyc/productionKyc.fixture.js";
import { requireFinancialKyc, requireReviewEvidence } from "../src/modules/kyc/financialEligibility.js";
import { createPayinRepository } from "../src/modules/payments/payin/payin.repository.js";
import { createPayinLifecycle } from "../src/modules/payments/payin/payinLifecycle.service.js";
import { createMysqlPaymentRepository } from "../src/modules/payments/mysqlPayment.repository.js";
import { currentPayoutTerms } from "../src/modules/payments/payout/payoutTerms.js";

function production(t) {
  const previous = process.env;
  process.env = { ...previous, ...productionEnv };
  t.mock.method(fs, "readFileSync", path => {
    assert.equal(path, productionEnv.PAYTEAM_KYC_DISCLOSURES_PATH);
    return JSON.stringify(documentFixture);
  });
  t.after(() => { process.env = previous; });
}

const denied = { code: "FINANCIAL_KYC_REQUIRED" };

test("production eligibility uses only the owner's reviewed evidence and agreement", async t => {
  production(t);
  // SQLite exercises evidence selection only, without MySQL row locking.
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE users(id INTEGER, role_id INTEGER, status TEXT);
    CREATE TABLE roles(id INTEGER, slug TEXT);
    CREATE TABLE kyc_cases(id INTEGER, user_id INTEGER, status TEXT, reviewed_at INTEGER);
    CREATE TABLE kyc_verifications(id INTEGER, case_id INTEGER, verification_type TEXT, provider TEXT, status TEXT, verified_at INTEGER);
    CREATE TABLE kyc_identity_data(case_id INTEGER,user_id INTEGER,verification_id INTEGER,identity_type TEXT);
    CREATE TABLE bank_accounts(case_id INTEGER,verification_status TEXT,verified_at INTEGER,provider_reference TEXT);
    CREATE TABLE kyc_digilocker_sessions(user_id INTEGER,case_id INTEGER,verification_id INTEGER,
      verification_type TEXT,provider TEXT,status TEXT,consumed_at INTEGER,verified_at INTEGER,
      authorization_code_hash TEXT,code_verifier_hash TEXT,provider_init_status TEXT,provider_init_code TEXT);
    CREATE TABLE agreement_acceptances(case_id INTEGER, agreement_code TEXT, agreement_version TEXT, accepted_at INTEGER);
    INSERT INTO roles VALUES (2,'US');
    INSERT INTO users VALUES (1,2,'active'),(2,2,'active');
    INSERT INTO kyc_cases VALUES (11,1,'approved',3),(22,2,'approved',3);
    INSERT INTO kyc_verifications VALUES
      (1,11,'aadhaar','idto_digilocker_v1_prod_provider_trust','verified',1),(2,11,'pan','idto_pan_lite_prod','verified',1),
      (3,22,'aadhaar','idto_digilocker_v1_provider_trust','verified',1),(4,22,'pan','idto_pan_lite','verified',1);
    INSERT INTO kyc_identity_data VALUES (11,1,1,'aadhaar'),(11,1,2,'pan');
    INSERT INTO bank_accounts VALUES (11,'verified',1,'test');
    INSERT INTO kyc_digilocker_sessions VALUES (1,11,1,'aadhaar','idto_digilocker_v1_prod_provider_trust',
      'verified',1,1,'hash','hash','success','1000');
    INSERT INTO agreement_acceptances VALUES
      (11,'PAYTEAM_CUSTOMER_AGREEMENT','v1',2),(22,'PAYTEAM_CUSTOMER_AGREEMENT','v1',2);
  `);
  const db = { execute: (query, args) => [sql.prepare(query.replace(/ FOR SHARE$/, "")).all(...args)] };
  await requireFinancialKyc(db, "1");
  await assert.rejects(requireReviewEvidence(db, "11"), { code: "KYC_EVIDENCE_REQUIRED" });
  sql.exec("INSERT INTO agreement_acceptances VALUES (11,'PAYTEAM_CUSTOMER_AGREEMENT','v2',2)");
  await requireReviewEvidence(db, "11");
  await requireFinancialKyc(db, "1");
  sql.exec("INSERT INTO kyc_digilocker_sessions SELECT * FROM kyc_digilocker_sessions");
  await requireFinancialKyc(db, "1");
  await assert.rejects(requireFinancialKyc(db, "2"), denied);
  await assert.rejects(requireFinancialKyc(db, "3"), denied);
  for (const change of [
    "UPDATE users SET status='inactive'",
    "UPDATE kyc_cases SET status='submitted'",
    "UPDATE kyc_cases SET reviewed_at=NULL",
    "UPDATE kyc_verifications SET provider='idto_pan_lite_mock' WHERE verification_type='pan'",
    "UPDATE kyc_verifications SET provider='idto_digilocker_v1_dev_unverified' WHERE verification_type='pan'",
    "UPDATE kyc_verifications SET provider='unknown'",
    "UPDATE kyc_verifications SET verified_at=4",
    "UPDATE kyc_verifications SET status='pending'",
    "UPDATE agreement_acceptances SET agreement_code='PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT'",
    "UPDATE agreement_acceptances SET agreement_version=''",
    "INSERT INTO agreement_acceptances VALUES (11,'PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT','dev-v1',4)",
    "INSERT INTO kyc_verifications VALUES (5,11,'pan','idto_pan_lite_mock','failed',1)",
    "INSERT INTO kyc_verifications VALUES (5,11,'pan','idto_pan_lite_prod','verified',1)",
    "UPDATE kyc_verifications SET provider='idto_pan_lite' WHERE id=2",
    "UPDATE kyc_identity_data SET user_id=2",
    "UPDATE kyc_digilocker_sessions SET user_id=2",
    "UPDATE kyc_digilocker_sessions SET status='processing'",
    "UPDATE kyc_digilocker_sessions SET code_verifier_hash=NULL",
    "UPDATE kyc_verifications SET provider='idto_digilocker_v1_provider_trust' WHERE id=1",
    "UPDATE bank_accounts SET provider_reference=NULL",
    "UPDATE agreement_acceptances SET agreement_version='unapproved'",
    "UPDATE agreement_acceptances SET accepted_at=4",
    "DELETE FROM agreement_acceptances WHERE case_id=11",
  ]) {
    sql.exec("SAVEPOINT fixture");
    sql.exec(change);
    await assert.rejects(requireFinancialKyc(db, "1"), denied, change);
    sql.exec("ROLLBACK TO fixture");
    sql.exec("RELEASE fixture");
  }
  await requireFinancialKyc(db, "1");
});

test("worker checks reject ineligible owners before verification, dispatch or wallet posting", async t => {
  production(t);
  const row = { user_id: "7", request_id: "order-123", gateway_code: "SILVER_PG_5",
    status: "PENDING", provider_order_id: "test", id: "9" };
  const writes = [];
  const db = {
    async getConnection() { return this; },
    async beginTransaction() {}, async rollback() {}, release() {},
    async execute(query, args) {
      if (query.includes("SELECT v.verification_type")) {
        assert.equal(args[0], "7");
        return [[]];
      }
      if (query.includes("FROM payout_dispatch_outbox")) return [[{ state: "READY" }]];
      if (/^SELECT/.test(query) && /FROM (payment_transactions|payouts)/.test(query)) return [[row]];
      writes.push(query);
      throw new Error("Unexpected operation");
    },
  };
  const repository = createPayinRepository(db);
  const provider = { checkStatus: t.mock.fn() };
  const service = createPayinLifecycle({ repository, provider });
  await assert.rejects(repository.customerFor("7"), denied);
  await assert.rejects(service.refresh({ userId: "7", requestId: row.request_id }, row), denied);
  assert.equal(provider.checkStatus.mock.callCount(), 0);
  await assert.rejects(repository.applyVerifiedStatus("7", row.request_id, {}), denied);
  await assert.rejects(repository.releaseProviderT1({ requestId: row.request_id }), denied);
  await assert.rejects(currentPayoutTerms(db, { userId: "7" }), denied);
  const payouts = createMysqlPaymentRepository(db);
  await assert.rejects(payouts.claimPayoutDispatch(row.request_id), denied);
  await assert.rejects(payouts.beginPayoutSubmission(row.request_id, "lease"), denied);
  assert.deepEqual(writes, []);
});

test("non-production keeps existing development and test checks", async t => {
  const previous = process.env;
  t.after(() => { process.env = previous; });
  for (const mode of ["development", "test"]) {
    process.env = { ...previous, APP_ENV: mode, NODE_ENV: mode };
    await requireFinancialKyc({ execute: () => assert.fail("unexpected production check") }, "7");
  }
});
