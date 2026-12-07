import assert from "node:assert/strict";
import { test } from "node:test";
import "../../auth/setupEnv.js";
import pool from "../../../config/db.js";
import statusModel from "./status.model.js";
import statusService from "./status.service.js";
import statusController from "./status.controller.js";
import { buildSubmissionStatus } from "../submission/submission.service.js";

const caseRow = {
  id: 13, status: "pending", steps_completed: 2,
  submitted_at: null, reviewed_at: null, rejection_reason: null,
};
const steps = [1, 2, 3, 4, 5, 6, 7].map(step_number => ({
  step_number, status: step_number <= 2 ? "completed" : "pending", completed_at: null,
}));
const includeSubmission = { includeSubmission: true };

test("overview model reads active owner, bounded cases and ordered steps in one query", async (t) => {
  let calls = 0;
  const rows = steps.map(step => ({
    case_id: caseRow.id, case_status: caseRow.status,
    steps_completed: caseRow.steps_completed, submitted_at: null, reviewed_at: null,
    rejection_reason: null, step_number: step.step_number, step_status: step.status, completed_at: null,
  }));
  t.mock.method(pool, "execute", async (sql, params) => {
    calls++;
    assert.deepEqual(params, ["52", "52"]);
    for (const pattern of [/WHERE user_id = \?/, /LIMIT 2/, /c\.user_id = u\.id/, /u\.id = \? AND u\.status = 'active'/, /JOIN roles r ON r\.id = u\.role_id/, /LEFT JOIN kyc_steps s ON s\.case_id = c\.id/, /ORDER BY c\.id ASC, s\.step_number ASC/]) assert.match(sql, pattern);
    assert.doesNotMatch(sql, /SELECT \*|payload_ciphertext|masked_identifier|password/i);
    return [rows];
  });
  assert.deepEqual(await statusModel.findCaseProgressByUserId("52"), { active: true, cases: [caseRow], steps });
  assert.equal(calls, 1);
});

test("overview model distinguishes inactive user, absent case, absent steps and duplicate cases", async (t) => {
  let rows = [];
  t.mock.method(pool, "execute", async () => [rows]);
  assert.deepEqual(await statusModel.findCaseProgressByUserId("52"), { active: false, cases: [], steps: [] });
  rows = [{ case_id: null, step_number: null }];
  assert.deepEqual(await statusModel.findCaseProgressByUserId("52"), { active: true, cases: [], steps: [] });
  const row = { case_id: 13, case_status: "pending", steps_completed: 0, submitted_at: null, reviewed_at: null, rejection_reason: null, step_number: null };
  rows = [row];
  assert.deepEqual((await statusModel.findCaseProgressByUserId("52")).steps, []);
  rows = [row, { ...row, case_id: 14 }];
  const progress = await statusModel.findCaseProgressByUserId("52");
  assert.equal(progress.cases.length, 2);
  assert.deepEqual(progress.steps, []);
});

test("combined status reuses case and steps and preserves legacy submission projection and masking", async (t) => {
  let calls = 0;
  const completed = steps.map(step => ({ ...step, status: step.step_number <= 3 ? "completed" : "pending" }));
  t.mock.method(statusModel, "findCaseProgressByUserId", async id => {
    calls++;
    assert.equal(id, "52");
    return { active: true, cases: [caseRow], steps: completed };
  });
  t.mock.method(statusModel, "findCasesByUserId", async () => { assert.fail("duplicate case lookup"); });
  t.mock.method(statusModel, "findStepsByCaseId", async () => { assert.fail("duplicate step lookup"); });
  t.mock.method(statusModel, "findVerifiedAadhaarByCaseId", async id => {
    assert.equal(id, 13);
    return [{ masked_identifier: "XXXXXX1234", verified_name: "Synthetic Customer" }];
  });
  t.mock.method(statusModel, "findVerifiedPanByCaseId", async id => {
    assert.equal(id, 13);
    return [{ masked_identifier: "XXXXXX234F", verified_name: "Synthetic Customer" }];
  });
  const result = await statusService.getKycStatus("52", includeSubmission);
  assert.equal(calls, 1);
  assert.deepEqual(result.completedSteps, [1, 2, 3]);
  assert.equal(result.currentStep, 4);
  assert.deepEqual(result.aadhaar, { maskedIdentifier: "•••• •••• 1234", verifiedName: "Synthetic Customer" });
  assert.deepEqual(result.pan, { maskedIdentifier: "XXXXXX234F", verifiedName: "Synthetic Customer" });
  assert.deepEqual(result.submission, buildSubmissionStatus(caseRow, completed));
  assert.deepEqual(result.submission.incompleteSteps.map(step => step.stepNumber), [4, 5, 6]);
  assert.equal(result.submission.isReadyForSubmission, false);
});

test("combined status preserves no-case, inactive, ambiguous and database-error handling", async (t) => {
  let progress = { active: true, cases: [], steps: [] };
  let fail = false;
  t.mock.method(statusModel, "findCaseProgressByUserId", async () => {
    if (fail) throw new Error("private SQL detail");
    return progress;
  });
  assert.deepEqual(await statusService.getKycStatus("52", includeSubmission), {
    hasCase: false, status: null, currentStep: null, completedSteps: [], currentStepDetails: null, submission: null,
  });
  progress = { active: false, cases: [], steps: [] };
  await assert.rejects(statusService.getKycStatus("52", includeSubmission), { statusCode: 401, code: "UNAUTHORIZED" });
  progress = { active: true, cases: [caseRow, { ...caseRow, id: 14 }], steps: [] };
  await assert.rejects(statusService.getKycStatus("52", includeSubmission), { statusCode: 409, code: "KYC_CASE_AMBIGUOUS" });
  fail = true;
  await assert.rejects(statusService.getKycStatus("52", includeSubmission), error => error.statusCode === 503 && error.code === "SERVICE_UNAVAILABLE" && !error.message.includes("private SQL detail"));
});

test("combined status preserves rejection, submitted/approved states and submission readiness", async (t) => {
  let current = caseRow;
  const completed = steps.map(step => ({ ...step, status: step.step_number <= 6 ? "completed" : "pending" }));
  t.mock.method(statusModel, "findCaseProgressByUserId", async () => ({ active: true, cases: [current], steps: completed }));
  t.mock.method(statusModel, "findVerifiedAadhaarByCaseId", async () => [{ masked_identifier: "999999999999" }]);
  t.mock.method(statusModel, "findVerifiedPanByCaseId", async () => [{ masked_identifier: "ABCDE1234F" }]);
  for (const status of ["pending", "rejected", "submitted", "under_review", "approved"]) {
    current = { ...caseRow, status, rejection_reason: status === "rejected" ? "Upload fresh media" : null };
    const result = await statusService.getKycStatus("52", includeSubmission);
    assert.equal(result.status, status);
    assert.equal(result.submission.status, status);
    assert.equal(result.submission.rejectionReason, current.rejection_reason);
    assert.equal(result.submission.isReadyForSubmission, status === "pending");
    assert.equal(result.submission.isSubmitted, ["submitted", "under_review", "approved"].includes(status));
    assert.equal("aadhaar" in result, false);
    assert.equal("pan" in result, false);
  }
});

test("combined status still rejects duplicate verified Aadhaar and PAN rows", async (t) => {
  const completed = steps.map(step => ({ ...step, status: step.step_number <= 3 ? "completed" : "pending" }));
  t.mock.method(statusModel, "findCaseProgressByUserId", async () => ({ active: true, cases: [caseRow], steps: completed }));
  let aadhaar = [{ masked_identifier: "XXXXXX1234" }, { masked_identifier: "XXXXXX5678" }];
  t.mock.method(statusModel, "findVerifiedAadhaarByCaseId", async () => aadhaar);
  t.mock.method(statusModel, "findVerifiedPanByCaseId", async () => [{ masked_identifier: "XXXXXX234F" }, { masked_identifier: "XXXXXX567P" }]);
  await assert.rejects(statusService.getKycStatus("52", includeSubmission), { code: "AADHAAR_VERIFICATION_AMBIGUOUS" });
  aadhaar = aadhaar.slice(0, 1);
  await assert.rejects(statusService.getKycStatus("52", includeSubmission), { code: "PAN_VERIFICATION_AMBIGUOUS" });
});

test("status controller opts in explicitly, uses authenticated identity and disables caching", async (t) => {
  const calls = [];
  t.mock.method(statusService, "getKycStatus", async (...args) => {
    calls.push(args);
    return { hasCase: false, ...(args[1]?.includeSubmission ? { submission: null } : {}) };
  });
  async function request(query) {
    return new Promise((resolve, reject) => {
      const headers = {};
      const res = {
        set(name, value) { headers[name] = value; return this; },
        status(code) { assert.equal(code, 200); return this; },
        json(body) { resolve({ headers, data: body.data }); return this; },
      };
      statusController.getKycStatus({ user: { id: "52" }, query }, res, reject);
    });
  }
  const combined = await request({ includeSubmission: "true", userId: "99" });
  assert.deepEqual(combined, { headers: { "Cache-Control": "no-store" }, data: { hasCase: false, submission: null } });
  const legacy = await request({ includeSubmission: "false" });
  assert.deepEqual(legacy.data, { hasCase: false });
  assert.deepEqual(calls, [["52", includeSubmission], ["52"]]);
});


test("standalone status uses the consolidated query and keeps its exact public response", async (t) => {
  const calls = [];
  const rows = steps.map(step => ({
    case_id: caseRow.id, case_status: caseRow.status,
    steps_completed: caseRow.steps_completed, submitted_at: null,
    reviewed_at: null, rejection_reason: "internal rejection detail",
    step_number: step.step_number, step_status: step.status, completed_at: null,
  }));
  t.mock.method(pool, "execute", async (sql, params) => {
    calls.push(sql);
    if (calls.length === 1) {
      assert.match(sql, /LEFT JOIN kyc_steps/);
      assert.deepEqual(params, ["52", "52"]);
      return [rows];
    }
    assert.equal(calls.length, 2);
    assert.match(sql, /verification_type = 'aadhaar'/);
    assert.deepEqual(params, [13]);
    return [[{ masked_identifier: "XXXXXX1234", verified_name: "Synthetic Customer" }]];
  });
  const result = await statusService.getKycStatus("52");
  assert.equal(calls.length, 2);
  assert.deepEqual(result, {
    hasCase: true, status: "pending", completedSteps: [1, 2], currentStep: 3,
    currentStepDetails: { stepNumber: 3, status: "pending", completedAt: null },
    aadhaar: { maskedIdentifier: "•••• •••• 1234", verifiedName: "Synthetic Customer" },
  });
});

test("standalone status rejects inactive accounts and ambiguous cases without identity queries", async (t) => {
  let progress = { active: false, cases: [], steps: [] };
  t.mock.method(statusModel, "findCaseProgressByUserId", async () => progress);
  t.mock.method(statusModel, "findVerifiedAadhaarByCaseId", async () => assert.fail("unexpected identity query"));
  t.mock.method(statusModel, "findVerifiedPanByCaseId", async () => assert.fail("unexpected identity query"));
  await assert.rejects(statusService.getKycStatus("52"), { statusCode: 401, code: "UNAUTHORIZED" });
  progress = { active: true, cases: [caseRow, { ...caseRow, id: 14 }], steps: [] };
  await assert.rejects(statusService.getKycStatus("52"), { statusCode: 409, code: "KYC_CASE_AMBIGUOUS" });
});


test("operator-deferred PAN remains incomplete and prevents final submission", async t => {
  const deferred = steps.map(step => step.step_number === 3 ? {...step,status:"failed",failure_code:"PAN_DEFERRED_PROVIDER_BUSY"} : step);
  let current = deferred;
  t.mock.method(statusModel,"findCaseProgressByUserId",async()=>({active:true,cases:[caseRow],steps:current}));
  t.mock.method(statusModel,"findVerifiedAadhaarByCaseId",async()=>[]);
  t.mock.method(statusModel,"findVerifiedPanByCaseId",async()=>assert.fail("Deferred PAN is not verified"));
  let result = await statusService.getKycStatus("52",includeSubmission);
  assert.equal(result.panDeferred,true);
  assert.equal(result.currentStep,4);
  assert.deepEqual(result.completedSteps,[1,2]);
  current=deferred.map(step=>[4,5,6].includes(step.step_number)?{...step,status:"completed"}:step);
  result=await statusService.getKycStatus("52",includeSubmission);
  assert.equal(result.currentStep,3);
  assert.equal(result.submission.isReadyForSubmission,false);
  assert.deepEqual(result.submission.incompleteSteps.map(step=>step.stepNumber),[3]);
  current=current.map(step=>step.step_number===3?{...step,failure_code:"PAN_INVALID"}:step);
  result=await statusService.getKycStatus("52",includeSubmission);
  assert.equal(result.panDeferred,undefined);
});
