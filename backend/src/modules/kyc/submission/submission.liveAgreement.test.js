import "../../auth/setupEnv.js";
import "../../../config/env.js";
import assert from "node:assert/strict";
import { test } from "node:test";

// Explicit live-development configuration using synthetic credentials. This
// process never contacts IDTO, Cloudinary or a real database.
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
  PAYTEAM_KYC_DISCLOSURES_PATH: "",
});

const { default: submissionService } = await import("./submission.service.js");
const { default: submissionModel } = await import("./submission.model.js");
const { default: agreementModel } =
  await import("../agreement/agreement.model.js");
const { default: pool } = await import("../../../config/db.js");
const { getLiveKycConfig } = await import("../liveKycConfig.js");

function mockSubmission(t, accepted) {
  const calls = [];
  const unexpected = async () => {
    throw new Error("Unexpected real database or provider access");
  };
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
  t.mock.method(submissionModel, "findActiveUserForUpdate", async () => ({
    id: 1,
    status: "active",
  }));
  t.mock.method(submissionModel, "findCasesByUserIdForUpdate", async () => [
    { id: 25, user_id: 1, status: "pending", steps_completed: 6 },
  ]);
  t.mock.method(submissionModel, "findStepsByCaseId", async () =>
    Array.from({ length: 7 }, (_, i) => ({
      step_number: i + 1,
      status: i < 6 ? "completed" : "pending",
    })),
  );
  t.mock.method(
    agreementModel,
    "findAgreementAcceptance",
    async (conn, caseId, code, version) => {
      assert.equal(conn, connection);
      assert.equal(caseId, 25);
      assert.equal(code, "PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT");
      assert.equal(version, "dev-v1");
      calls.push("agreement");
      return accepted ? { id: 101 } : null;
    },
  );
  t.mock.method(submissionModel, "submitKycCase", async () => {
    calls.push("submit");
    return true;
  });
  t.mock.method(submissionModel, "completeStep7", async () => {
    calls.push("step7");
    return true;
  });
  t.mock.method(submissionModel, "updateCompletedStepsCount", async () => 7);
  t.mock.method(submissionModel, "insertStatusHistory", async () => {
    calls.push("history");
    return 1;
  });
  return calls;
}

test("live submission rolls back when current agreement is missing", async (t) => {
  assert.equal(getLiveKycConfig().agreement.version, "dev-v1");
  const calls = mockSubmission(t, false);
  await assert.rejects(() => submissionService.submitKycApplication(1), {
    code: "AGREEMENT_VERSION_MISMATCH",
  });
  assert.deepEqual(calls, ["begin", "agreement", "rollback", "release"]);
});

test("live submission commits only after checking current agreement acceptance", async (t) => {
  const calls = mockSubmission(t, true);
  const result = await submissionService.submitKycApplication(1);
  assert.equal(result.status, "submitted");
  assert.equal(result.steps_completed, 7);
  assert.deepEqual(calls, [
    "begin",
    "agreement",
    "submit",
    "step7",
    "history",
    "commit",
    "release",
  ]);
});
