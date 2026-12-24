import "../src/modules/auth/setupEnv.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { once } from "node:events";
import jwt from "jsonwebtoken";
import { JWT_AUDIENCE, JWT_ISSUER } from "../src/config/auth.js";
import pool from "../src/config/db.js";
import auth from "../src/modules/auth/auth.model.js";
import admin from "../src/modules/admin/kyc/adminKyc.model.js";
import agreements from "../src/modules/kyc/agreement/agreement.model.js";
import submission from "../src/modules/kyc/submission/submission.model.js";
import { productionEnv, documentFixture, verifiedKycRows } from "../src/modules/kyc/productionKyc.fixture.js";

test("hosted KYC enforces consent, current terms, customer and admin roles and audited review", async t => {
  const previous = process.env;
  process.env = { ...previous, ...productionEnv, REDIS_PASSWORD: "fixture", SERVE_FRONTEND: "false" };
  t.after(() => { process.env = previous; });
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (path, ...args) => path === productionEnv.PAYTEAM_KYC_DISCLOSURES_PATH
    ? JSON.stringify(documentFixture) : read(path, ...args));
  const localFetch = globalThis.fetch;
  const unexpected = async () => assert.fail("Unexpected external dependency");
  t.mock.method(globalThis, "fetch", unexpected);
  // The mounted admin routes also record the HTTP outcome, independently of KYC history.
  const auditWrites = [];
  t.mock.method(pool, "execute", async (sql, args) => {
    assert.match(sql, /^INSERT INTO admin_activity_logs/);
    auditWrites.push(args);
    return [{ affectedRows: 1 }];
  });
  t.mock.method(pool, "getConnection", unexpected);
  t.mock.method(auth, "isUserActive", async () => true);
  t.mock.method(auth, "isAdmin", async id => id === "1");
  const history = [];
  let evidence = false;
  const connection = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async execute(sql, args) {
      assert.match(sql, /SELECT v.verification_type/);
      assert.equal(String(args[0]), "25");
      return evidence ? verifiedKycRows() : [[]];
    },
  };
  for (const model of [submission, admin]) {
    t.mock.method(model, "getConnection", async () => connection);
    t.mock.method(model, "insertStatusHistory", async (_, entry) => history.push(entry));
  }
  t.mock.method(submission, "findActiveUserForUpdate", async () => ({ id: 2, status: "active" }));
  t.mock.method(submission, "findCasesByUserIdForUpdate", async () => [{ id: 25, user_id: 2, status: "pending" }]);
  t.mock.method(submission, "findStepsByCaseId", async () =>
    Array.from({ length: 6 }, (_, i) => ({ step_number: i + 1, status: "completed" })));
  t.mock.method(agreements, "findAgreementAcceptance", async (_, id, code, version) =>
    id === 25 && code === "PAYTEAM_CUSTOMER_AGREEMENT" && version === "v2" ? { id: 1 } : null);
  for (const method of ["submitKycCase", "completeStep7", "updateCompletedStepsCount"])
    t.mock.method(submission, method, async () => 7);
  t.mock.method(admin, "findKycCaseForUpdate", async () => ({ id: 25, status: "submitted" }));
  t.mock.method(admin, "approveKycCase", async () => true);
  t.mock.method(admin, "rejectKycCase", async () => true);

  const { default: app } = await import("../src/app.js");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function request(path, status, subject = "2", body = {}) {
    const headers = { "Content-Type": "application/json" };
    if (subject) headers.Authorization = "Bearer " + jwt.sign({ ver: 0 }, process.env.JWT_SECRET,
      { subject, issuer: JWT_ISSUER, audience: JWT_AUDIENCE, expiresIn: "1m" });
    const result = await localFetch("http://127.0.0.1:" + server.address().port + "/api/" + path, {
      headers, method: path.startsWith("admin/") ? "PATCH" : "POST", body: JSON.stringify(body),
    });
    const data = await result.json();
    assert.equal(result.status, status, path + " " + data.message);
    if (status === 409 && (path === "kyc/submit" || path.endsWith("/approve"))) {
      assert.equal(data.code, "KYC_EVIDENCE_REQUIRED");
      assert.deepEqual(data.errors, [{ reason: "REVIEW_REQUIRED" }]);
    }
    return data.code;
  }
  for (const step of ["digilocker/aadhaar/initiate", "pan/verify", "bank-details/verify", "media/upload"]) {
    await request("kyc/" + step, 401, null);
    assert.equal(await request("kyc/" + step, 400), "CONSENT_REQUIRED");
    await request("kyc/" + step, 403, "1");
  }
  await request("kyc/agreement/accept", 409, "2", {
    accepted: true, agreementCode: "PAYTEAM_CUSTOMER_AGREEMENT", agreementVersion: "v1",
  });
  await request("kyc/submit", 409);
  await request("admin/kyc/25/approve", 403);
  await request("admin/kyc/25/approve", 409, "1");
  assert.deepEqual(history, []);
  evidence = true;
  await request("kyc/submit", 200);
  await request("admin/kyc/25/approve", 200, "1");
  evidence = false;
  await request("admin/kyc/25/reject", 200, "1", { rejectionReason: "Incomplete evidence" });
  assert.deepEqual(history.map(entry => entry.newStatus), ["submitted", "approved", "rejected"]);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  assert.deepEqual(auditWrites.map(args => [args[0], args[4], args[5]]), [
    ["1", "failed", 409], ["1", "success", 200], ["1", "success", 200],
  ]);
});
