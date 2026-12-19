import "../src/modules/auth/setupEnv.js";
import "../src/config/env.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentFixture } from "../src/modules/kyc/productionKyc.fixture.js";
import { before, test } from "node:test";

// Explicit live-development configuration using synthetic credentials. This
// process never contacts IDTO, R2 or a real database.
Object.assign(process.env, {
  APP_ENV: "development",
  NODE_ENV: "development",
  PAYTEAM_LIVE_KYC_ENABLED: "true",
  IDTO_PROVIDER_MODE: "idto",
  IDTO_SKIP_XML_SIGNATURE_VERIFICATION: "false",
  IDTO_CLIENT_ID: "synthetic-client",
  IDTO_API_KEY: "synthetic-key",
  IDTO_BASE_URL: "https://prod.idto.ai",
  PUBLIC_BACKEND_URL: "https://test.example",
  PAYTEAM_AADHAAR_TRUST_MODE: "idto_provider",
  PAYTEAM_KYC_DISCLOSURES_PATH: "synthetic.json",
});

const { default: submissionService } = await import("../src/modules/kyc/submission/submission.service.js");
const { default: submissionModel } = await import("../src/modules/kyc/submission/submission.model.js");
const { default: agreementModel } = await import("../src/modules/kyc/agreement/agreement.model.js");
const { default: pool } = await import("../src/config/db.js");
const { getLiveKycConfig } = await import("../src/modules/kyc/liveKycConfig.js");

const agreement = { ...documentFixture.agreement, version: "draft-1" };
before(() => {
  const read = fs.readFileSync;
  try {
    fs.readFileSync = (path, ...args) => path === "synthetic.json"
      ? JSON.stringify({ ...documentFixture, production: undefined, agreement })
      : read(path, ...args);
    assert.deepEqual(getLiveKycConfig().agreement, agreement);
  } finally {
    fs.readFileSync = read;
  }
});

function mockSubmission(t, accepted) {
  const calls = [];
  const unexpected = async () => { throw new Error("Unexpected real database or provider access"); };
  t.mock.method(pool, "getConnection", unexpected);
  t.mock.method(pool, "execute", unexpected);
  t.mock.method(pool, "query", unexpected);
  t.mock.method(globalThis, "fetch", unexpected);
  const connection = {
    beginTransaction: async () => calls.push("begin"),
    commit: async () => calls.push("commit"),
    rollback: async () => calls.push("rollback"),
    release: () => calls.push("release"),
    execute: unexpected,
  };
  t.mock.method(submissionModel, "getConnection", async () => connection);
  t.mock.method(submissionModel, "findActiveUserForUpdate", async () => ({ id: 1, status: "active" }));
  t.mock.method(submissionModel, "findCasesByUserIdForUpdate", async () => [{ id: 25, user_id: 1, status: "pending", steps_completed: 6 }]);
  t.mock.method(submissionModel, "findStepsByCaseId", async () => Array.from({ length: 7 }, (_, i) => ({ step_number: i + 1, status: i < 6 ? "completed" : "pending" })));
  t.mock.method(agreementModel, "findAgreementAcceptance", async (conn, caseId, code, version) => {
    assert.equal(conn, connection);
    assert.equal(caseId, 25);
    assert.equal(code, "PAYTEAM_CUSTOMER_AGREEMENT");
    assert.equal(version, "draft-1");
    calls.push("agreement");
    return accepted ? { id: 101 } : null;
  });
  t.mock.method(submissionModel, "submitKycCase", async () => { calls.push("submit"); return true; });
  t.mock.method(submissionModel, "completeStep7", async () => { calls.push("step7"); return true; });
  t.mock.method(submissionModel, "updateCompletedStepsCount", async () => 7);
  t.mock.method(submissionModel, "insertStatusHistory", async () => { calls.push("history"); return 1; });
  return calls;
}

test("live submission rolls back when current agreement is missing", async (t) => {
  assert.equal(getLiveKycConfig().agreement.version, "draft-1");
  const calls = mockSubmission(t, false);
  await assert.rejects(() => submissionService.submitKycApplication(1), { code: "AGREEMENT_VERSION_MISMATCH" });
  assert.deepEqual(calls, ["begin", "agreement", "rollback", "release"]);
});

test("live submission commits only after checking current agreement acceptance", async (t) => {
  const calls = mockSubmission(t, true);
  const result = await submissionService.submitKycApplication(1);
  assert.equal(result.status, "submitted");
  assert.equal(result.steps_completed, 7);
  assert.deepEqual(calls, ["begin", "agreement", "submit", "step7", "history", "commit", "release"]);
});

test("local agreement returns the configured document and recognizes draft-1 without rewriting it", async t => {
  const service = await import("../src/modules/kyc/agreement/agreement.service.js");
  t.mock.method(agreementModel, "findActiveUser", async () => ({ status: "active" }));
  t.mock.method(agreementModel, "findCasesByUserId", async () => [{ id: 25 }]);
  t.mock.method(agreementModel, "findAgreementAcceptance", async (_, id, code, version) =>
    id === 25 && code === agreement.code && version === "draft-1" ? { accepted_at: 123 } : null);
  assert.deepEqual(await service.getAgreementDetails(1), {
    agreementCode: agreement.code, agreementVersion: agreement.version, title: agreement.title,
    content: agreement.content, isAccepted: true, acceptedAt: 123,
  });
  for (const [agreementCode, agreementVersion] of [
    [agreement.code, undefined], [agreement.code, "stale"],
    ["PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT", "dev-v1"],
  ]) {
    await assert.rejects(service.acceptAgreement(1, { accepted: true, agreementCode, agreementVersion }),
      { code: "AGREEMENT_VERSION_MISMATCH" });
  }
});

test("acceptance stores only the current version and preserves its timestamp after a restart", async t => {
  const { acceptAgreement } = await import("../src/modules/kyc/agreement/agreement.service.js");
  const connection = { async beginTransaction() {}, async commit() {}, async rollback() {}, release() {} };
  let record;
  const inserts = [];
  const methods = {
    getConnection: () => connection,
    findActiveUserForUpdate: () => ({ status: "active" }),
    findCasesByUserIdForUpdate: () => [{ id: 25, status: "pending" }],
    findStepByCaseIdAndNumber: (_, id, step) => ({ status: step === 5 ? "completed" : "pending" }),
    findAgreementAcceptance: () => record,
    insertAgreementAcceptance: (_, row) => inserts.push(row),
    completeStep6: () => true,
    updateCompletedStepsCount: () => 6,
  };
  for (const [name, method] of Object.entries(methods)) t.mock.method(agreementModel, name, method);
  const body = { accepted: true, agreementCode: agreement.code, agreementVersion: agreement.version };
  const result = await acceptAgreement(1, body);
  assert.deepEqual(inserts, [{ caseId: 25, agreementCode: agreement.code,
    agreementVersion: "draft-1", acceptedAt: new Date(result.acceptedAt) }]);
  record = { accepted_at: new Date("2025-01-01T00:00:00Z") };
  assert.equal((await acceptAgreement(1, body)).acceptedAt, record.accepted_at.toISOString());
  assert.equal(inserts.length, 1);
});
