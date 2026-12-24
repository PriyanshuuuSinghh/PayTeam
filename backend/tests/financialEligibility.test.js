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
import { currentPayoutTerms } from "../src/modules/payments/payout/transfer/payoutTerms.js";

function production(t) {
  const previous = process.env;
  process.env = { ...previous, ...productionEnv };
  t.mock.method(fs, "readFileSync", path => {
    assert.equal(path, productionEnv.PAYTEAM_KYC_DISCLOSURES_PATH);
    return JSON.stringify({
      ...documentFixture,
      production: { ...documentFixture.production, approvedPriorAgreementVersions: ["v1", "draft-1"] },
    });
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
    CREATE TABLE kyc_cases(id INTEGER, user_id INTEGER, status TEXT, reviewed_at INTEGER,submitted_at INTEGER,rejection_reason TEXT);
    CREATE TABLE kyc_steps(case_id INTEGER,step_number INTEGER,status TEXT,completed_at INTEGER,failure_code TEXT);
    CREATE TABLE kyc_status_history(id INTEGER,case_id INTEGER,old_status TEXT,new_status TEXT,actor_user_id INTEGER,created_at INTEGER,reason TEXT);
    CREATE TABLE kyc_verifications(id INTEGER, case_id INTEGER, verification_type TEXT, provider TEXT, status TEXT, verified_at INTEGER,failure_code TEXT);
    CREATE TABLE kyc_identity_data(case_id INTEGER,user_id INTEGER,verification_id INTEGER,identity_type TEXT,payload_ciphertext BLOB);
    CREATE TABLE bank_accounts(case_id INTEGER,verification_status TEXT,verified_at INTEGER,provider_reference TEXT);
    CREATE TABLE kyc_digilocker_sessions(user_id INTEGER,case_id INTEGER,verification_id INTEGER,
      verification_type TEXT,provider TEXT,status TEXT,consumed_at INTEGER,verified_at INTEGER,
      authorization_code_hash TEXT,code_verifier_hash TEXT,provider_init_status TEXT,provider_init_code TEXT,failure_code TEXT);
    CREATE TABLE agreement_acceptances(case_id INTEGER, agreement_code TEXT, agreement_version TEXT, accepted_at INTEGER);
    INSERT INTO roles VALUES (2,'US'),(1,'AD');
    INSERT INTO users VALUES (1,2,'active'),(2,2,'active'),(3,1,'active');
    INSERT INTO kyc_cases VALUES (11,1,'approved',3,2,NULL),(22,2,'approved',3,2,NULL);
    INSERT INTO kyc_steps SELECT 11,column1,'completed',2,NULL FROM (VALUES (1),(2),(3),(4),(5),(6),(7));
    INSERT INTO kyc_status_history VALUES (1,11,'submitted','approved',3,3,NULL);
    INSERT INTO kyc_verifications VALUES
      (1,11,'aadhaar','idto_digilocker_v1_prod_provider_trust','verified',1,NULL),(2,11,'pan','idto_pan_lite_prod','verified',1,NULL),
      (3,22,'aadhaar','idto_digilocker_v1_provider_trust','verified',1,NULL),(4,22,'pan','idto_pan_lite','verified',1,NULL);
    INSERT INTO kyc_identity_data VALUES (11,1,1,'aadhaar',zeroblob(16)),(11,1,2,'pan',zeroblob(16));
    INSERT INTO bank_accounts VALUES (11,'verified',1,'test');
    INSERT INTO kyc_digilocker_sessions VALUES (1,11,1,'aadhaar','idto_digilocker_v1_prod_provider_trust',
      'verified',1,1,hex(zeroblob(32)),hex(zeroblob(32)),'success','1000',NULL);
    INSERT INTO agreement_acceptances VALUES
      (11,'PAYTEAM_CUSTOMER_AGREEMENT','v1',2),(22,'PAYTEAM_CUSTOMER_AGREEMENT','v1',2);
  `);
  const db = { execute: (query, args) => [sql.prepare(query.replace(/ FOR SHARE$/, "")
    .replace("CURRENT_TIMESTAMP(3)", "CURRENT_TIMESTAMP")
    .replace("TIMESTAMPADD(SECOND, 1, k.reviewed_at)", "(k.reviewed_at + 1)")).all(...args)] };
  // The stored approval works with onboarding disabled, including on a production runtime.
  const env = process.env;
  try {
    for (const mode of ["test", "development", "production"]) {
      process.env = { APP_ENV: mode, NODE_ENV: mode, PAYTEAM_LIVE_KYC_ENABLED: "false" };
      const approval = await requireFinancialKyc(db, "1");
      assert.equal(approval.kycId, "11");
    }
    sql.exec("SAVEPOINT aliases");
    sql.exec("UPDATE kyc_digilocker_sessions SET provider='idto_digilocker_v1_reviewed_provider_trust'");
    await requireFinancialKyc(db, "1");
    sql.exec("UPDATE kyc_digilocker_sessions SET provider='idto_digilocker_v1_reviewed_issuer_signature'");
    await assert.rejects(requireFinancialKyc(db, "1"), denied);
    sql.exec("ROLLBACK TO aliases; RELEASE aliases");
    sql.exec("SAVEPOINT stored");
    sql.exec("UPDATE agreement_acceptances SET agreement_version='draft-1'");
    await requireFinancialKyc(db, "1");
    sql.exec("UPDATE agreement_acceptances SET agreement_version=''");
    await assert.rejects(requireFinancialKyc(db, "1"), { ...denied, errors: [{ reason: "AGREEMENT_REQUIRED" }] });
    sql.exec("ROLLBACK TO stored; RELEASE stored");
    // Configured agreement restrictions still apply without onboarding credentials.
    process.env.PAYTEAM_KYC_DISCLOSURES_PATH = productionEnv.PAYTEAM_KYC_DISCLOSURES_PATH;
    await requireFinancialKyc(db, "1");
    sql.exec("SAVEPOINT restricted");
    sql.exec("UPDATE agreement_acceptances SET agreement_version='draft-1'");
    await requireFinancialKyc(db, "1");
    sql.exec("UPDATE agreement_acceptances SET agreement_version='withdrawn'");
    await assert.rejects(requireFinancialKyc(db, "1"), { ...denied, errors: [{ reason: "AGREEMENT_REQUIRED" }] });
    sql.exec("ROLLBACK TO restricted; RELEASE restricted");
  } finally {
    process.env = env;
  }
  await requireFinancialKyc(db, "1");
  await assert.rejects(requireReviewEvidence(db, "11"), { code: "KYC_EVIDENCE_REQUIRED", errors: [{ reason: "AGREEMENT_REQUIRED" }] });
  sql.exec("INSERT INTO agreement_acceptances VALUES (11,'PAYTEAM_CUSTOMER_AGREEMENT','v2',2)");
  await requireReviewEvidence(db, "11");
  await requireFinancialKyc(db, "1");
  sql.exec("SAVEPOINT reviewed");
  const review = await requireReviewEvidence(db, "11");
  sql.prepare("UPDATE kyc_status_history SET reason=?").run(review);
  let reads = 0;
  const fast = { execute(query, args) {
    reads++;
    assert.doesNotMatch(query, /kyc_steps|kyc_verifications|kyc_identity_data/);
    return db.execute(query, args);
  } };
  assert.equal((await requireFinancialKyc(fast, "1")).kycId, "11");
  assert.equal(reads, 1);
  for (const mutation of [
    "UPDATE agreement_acceptances SET agreement_code='withdrawn'",
    "UPDATE kyc_digilocker_sessions SET status='invalid'",
    "UPDATE users SET status='inactive' WHERE id=1",
    "UPDATE users SET role_id=1 WHERE id=1",
    "UPDATE kyc_cases SET status='rejected'",
    "UPDATE kyc_status_history SET reason='reviewed-v1:2:11:fake:v2'",
    "UPDATE kyc_status_history SET reason=replace(reason, ':v2', ':withdrawn')",
    "INSERT INTO kyc_status_history VALUES (2,11,'approved','revoked',3,3,NULL)",
  ]) {
    sql.exec("SAVEPOINT invalidate");
    sql.exec(mutation);
    await assert.rejects(requireFinancialKyc(fast, "1"), denied);
    sql.exec("ROLLBACK TO invalidate; RELEASE invalidate");
  }
  sql.exec("ROLLBACK TO reviewed; RELEASE reviewed");
  sql.exec("INSERT INTO kyc_digilocker_sessions SELECT * FROM kyc_digilocker_sessions");
  await requireFinancialKyc(db, "1");
  // Identical assurance captured by a reviewed local deployment stays eligible.
  sql.exec("SAVEPOINT equivalent");
  sql.exec(`UPDATE kyc_verifications SET provider='idto_digilocker_v1_reviewed_provider_trust' WHERE id=1;
    UPDATE kyc_digilocker_sessions SET provider='idto_digilocker_v1_reviewed_provider_trust';
    UPDATE kyc_verifications SET provider='idto_pan_lite_reviewed' WHERE id=2;`);
  await requireFinancialKyc(db, "1");
  await requireReviewEvidence(db, "11");
  sql.exec("ROLLBACK TO equivalent; RELEASE equivalent");
  await assert.rejects(requireFinancialKyc(db, "2"), denied);
  await assert.rejects(requireFinancialKyc(db, "3"), denied);
  for (const [change, reason] of [
    ["UPDATE users SET status='blocked' WHERE id=1", "REVIEW_REQUIRED"],
    ["UPDATE kyc_cases SET status='pending'", "REVIEW_REQUIRED"],
    ["UPDATE kyc_cases SET status='submitted'", "REVIEW_REQUIRED"],
    ["UPDATE kyc_cases SET status='rejected'", "REVIEW_REQUIRED"],
    ["UPDATE kyc_cases SET rejection_reason='invalid'", "REVIEW_REQUIRED"],
    ["UPDATE kyc_cases SET submitted_at=NULL", "REVIEW_REQUIRED"],
    ["UPDATE kyc_steps SET status='failed' WHERE step_number=5", "REVIEW_REQUIRED"],
    ["DELETE FROM kyc_status_history", "REVIEW_REQUIRED"],
    ["UPDATE kyc_status_history SET actor_user_id=1", "REVIEW_REQUIRED"],
    ["INSERT INTO kyc_status_history VALUES (2,11,'approved','revoked',3,3,NULL)", "REVIEW_REQUIRED"],
    ["INSERT INTO kyc_status_history VALUES (2,11,'approved','expired',3,3,NULL)", "REVIEW_REQUIRED"],
    ["UPDATE kyc_digilocker_sessions SET authorization_code_hash=NULL", "REVERIFICATION_REQUIRED"],
    ["UPDATE bank_accounts SET verification_status='pending'", "BANK_VERIFICATION_REQUIRED"],
    ["UPDATE agreement_acceptances SET agreement_version='unapproved'", "AGREEMENT_REQUIRED"],
  ]) {
    sql.exec("SAVEPOINT reason");
    sql.exec(change);
    await assert.rejects(requireFinancialKyc(db, "1"), { ...denied, errors: [{ reason }] });
    sql.exec("ROLLBACK TO reason; RELEASE reason");
  }
  for (const change of [
    "UPDATE users SET status='inactive'",
    "UPDATE kyc_cases SET reviewed_at=NULL",
    "UPDATE kyc_verifications SET provider='idto_pan_lite_mock' WHERE verification_type='pan'",
    "UPDATE kyc_verifications SET provider='idto_digilocker_v1_dev_unverified' WHERE verification_type='pan'",
    "UPDATE kyc_verifications SET provider='unknown'",
    "UPDATE kyc_verifications SET verified_at=4",
    "UPDATE kyc_verifications SET status='pending'",
    "UPDATE agreement_acceptances SET agreement_code='PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT'",
    "UPDATE agreement_acceptances SET agreement_version=''",
    "INSERT INTO agreement_acceptances VALUES (11,'PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT','dev-v1',4)",
    "INSERT INTO kyc_verifications VALUES (5,11,'pan','idto_pan_lite_mock','failed',1,NULL)",
    "INSERT INTO kyc_verifications VALUES (5,11,'pan','idto_pan_lite_prod','verified',1,NULL)",
    "UPDATE kyc_verifications SET provider='idto_pan_lite' WHERE id=2",
    "UPDATE kyc_verifications SET failure_code='invalid'",
    "UPDATE kyc_digilocker_sessions SET failure_code='invalid'",
    "UPDATE kyc_identity_data SET payload_ciphertext=zeroblob(0)",
    "UPDATE kyc_identity_data SET user_id=2",
    "UPDATE kyc_digilocker_sessions SET user_id=2",
    "UPDATE kyc_digilocker_sessions SET status='processing'",
    "UPDATE kyc_digilocker_sessions SET verified_at=4",
    "UPDATE kyc_digilocker_sessions SET consumed_at=2",
    "UPDATE kyc_digilocker_sessions SET code_verifier_hash=NULL",
    "UPDATE kyc_verifications SET provider='idto_digilocker_v1_provider_trust' WHERE id=1",
    "UPDATE bank_accounts SET provider_reference=NULL",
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

test("worker protections reject unsigned orders, unauthorized dispatch and wallet release", async t => {
  production(t);
  const row = { user_id: "7", request_id: "order-123", gateway_code: "SILVER_PG_5",
    status: "PENDING", provider_order_id: "test", id: "9" };
  const writes = [];
  const db = {
    async getConnection() { return this; },
    async beginTransaction() {}, async rollback() {}, release() {},
    async execute(query, args) {
      if (query.includes("SELECT decision.reason")) {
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
  await assert.rejects(service.refresh({ userId: "7", requestId: row.request_id }, row), { code: "PG5_RECOVERY_REVIEW" });
  assert.equal(provider.checkStatus.mock.callCount(), 0);
  await assert.rejects(repository.applyVerifiedStatus("7", row.request_id, {}), { code: "PG5_RECOVERY_REVIEW" });
  await assert.rejects(repository.releaseProviderT1({ requestId: row.request_id }), denied);
  await assert.rejects(currentPayoutTerms(db, { userId: "7" }), denied);
  const payouts = createMysqlPaymentRepository(db);
  await assert.rejects(payouts.claimPayoutDispatch(row.request_id), denied);
  await assert.rejects(payouts.beginPayoutSubmission(row.request_id, "lease"), denied);
  assert.deepEqual(writes, []);
});

test("development and test also reject missing financial evidence", async t => {
  const previous = process.env;
  t.after(() => { process.env = previous; });
  for (const mode of ["development", "test"]) {
    process.env = { ...previous, APP_ENV: mode, NODE_ENV: mode };
    await assert.rejects(requireFinancialKyc({ execute: () => [[]] }, "7"), denied);
  }
});
