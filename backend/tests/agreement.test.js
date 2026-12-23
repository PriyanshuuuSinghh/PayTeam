import "../src/modules/auth/setupEnv.js";

import test from "node:test";
import assert from "node:assert/strict";

import { validateAcceptAgreement } from "../src/modules/kyc/agreement/agreement.validator.js";
import agreementController from "../src/modules/kyc/agreement/agreement.controller.js";
import agreementService from "../src/modules/kyc/agreement/agreement.service.js";
import agreementModel from "../src/modules/kyc/agreement/agreement.model.js";

// Helper to mock express req, res, next
function createMockReqRes({ body = {}, user = { id: 1 } } = {}) {
  const req = {
    body,
    user,
    headers: {},
  };
  let statusCode = 200;
  let responseData = null;

  const res = {
    status(code) {
      statusCode = code;
      return res;
    },
    json(data) {
      responseData = data;
      return res;
    },
  };

  const next = (error) => {
    if (error) {
      throw error;
    }
  };

  return {
    req,
    res,
    next,
    getStatusCode: () => statusCode,
    getResponseData: () => responseData,
  };
}

// ----------------------------------------------------
// Validator Tests
// ----------------------------------------------------
test("agreement.validator: rejects non-object body", () => {
  const { req, res, next } = createMockReqRes({ body: null });
  assert.throws(() => validateAcceptAgreement(req, res, next), {
    message: "Request body must be a valid JSON object",
  });
});

test("agreement.validator: rejects unexpected fields", () => {
  const { req, res, next } = createMockReqRes({
    body: { accepted: true, unexpected: "bad" },
  });
  assert.throws(
    () => validateAcceptAgreement(req, res, next),
    (err) => {
      assert.match(err.message, /Unexpected request field: unexpected/);
      return true;
    },
  );
});

test("agreement.validator: rejects when accepted is missing or false", () => {
  const { req, res, next } = createMockReqRes({
    body: { accepted: false },
  });
  assert.throws(
    () => validateAcceptAgreement(req, res, next),
    (err) => {
      assert.match(err.message, /must accept the agreement terms/);
      return true;
    },
  );
});

test("agreement.validator: accepts valid acceptance and defaults only the customer code", () => {
  const { req, res, next } = createMockReqRes({
    body: { accepted: true },
  });
  validateAcceptAgreement(req, res, next);
  assert.equal(req.validatedBody.accepted, true);
  assert.equal(req.validatedBody.agreementCode, "PAYTEAM_CUSTOMER_AGREEMENT");
  assert.equal(req.validatedBody.agreementVersion, undefined);
});

test("agreement.validator: accepts custom agreement code and version", () => {
  const { req, res, next } = createMockReqRes({
    body: {
      accepted: true,
      agreementCode: "CUSTOM_AGREEMENT",
      agreementVersion: "v2.1",
    },
  });
  validateAcceptAgreement(req, res, next);
  assert.equal(req.validatedBody.accepted, true);
  assert.equal(req.validatedBody.agreementCode, "CUSTOM_AGREEMENT");
  assert.equal(req.validatedBody.agreementVersion, "v2.1");
});

test("agreement.validator: rejects oversized code or version", () => {
  const { req, res, next } = createMockReqRes({
    body: {
      accepted: true,
      agreementCode: "A".repeat(101),
    },
  });
  assert.throws(
    () => validateAcceptAgreement(req, res, next),
    (err) => {
      assert.match(err.message, /must not exceed 100 characters/);
      return true;
    },
  );
});

// ----------------------------------------------------
// Controller Tests
// ----------------------------------------------------
test("agreement.controller: getAgreementDetails rejects unauthenticated request", async () => {
  let capturedError = null;
  const req = { user: null };
  const res = {};
  const next = (err) => {
    capturedError = err;
  };
  await agreementController.getAgreementDetails(req, res, next);
  assert.equal(capturedError?.code, "UNAUTHORIZED");
});

test("agreement.controller: acceptAgreement rejects unauthenticated request", async () => {
  let capturedError = null;
  const req = { user: null, validatedBody: { accepted: true } };
  const res = {};
  const next = (err) => {
    capturedError = err;
  };
  await agreementController.acceptAgreement(req, res, next);
  assert.equal(capturedError?.code, "UNAUTHORIZED");
});

// ----------------------------------------------------
// Service Tests
// ----------------------------------------------------
test("agreement.service: does not serve AquaPay terms before PayTeam approval", async () => {
  const originalFindActiveUser = agreementModel.findActiveUser;
  const originalFindCasesByUserId = agreementModel.findCasesByUserId;
  const originalFindAgreementAcceptance =
    agreementModel.findAgreementAcceptance;

  agreementModel.findActiveUser = async (userId) => ({
    id: userId,
    name: "Ramesh Patel",
    email: "ramesh@example.com",
    mobile: "+919876543210",
    role_name: "Retailer",
    role_slug: "RT",
    shopname: "Patel Enterprises",
    address: "123 Market Rd",
    city: "Ahmedabad",
    state: "Gujarat",
    pincode: "380001",
    status: "active",
  });

  agreementModel.findCasesByUserId = async () => [
    {
      id: 10,
      user_id: 1,
      status: "pending",
      steps_completed: 5,
      business_type: "Retail Store",
    },
  ];

  agreementModel.findAgreementAcceptance = async () => null;

  try {
    await assert.rejects(
      () => agreementService.getAgreementDetails(1),
      (err) => err.code === "AGREEMENT_NOT_CONFIGURED",
    );
  } finally {
    agreementModel.findActiveUser = originalFindActiveUser;
    agreementModel.findCasesByUserId = originalFindCasesByUserId;
    agreementModel.findAgreementAcceptance = originalFindAgreementAcceptance;
  }
});

test("agreement.service: does not write agreement acceptance before PayTeam approval", async () => {
  const originalGetConnection = agreementModel.getConnection;
  const originalFindActiveUserForUpdate =
    agreementModel.findActiveUserForUpdate;
  const originalFindCasesByUserIdForUpdate =
    agreementModel.findCasesByUserIdForUpdate;
  const originalFindStepByCaseIdAndNumber =
    agreementModel.findStepByCaseIdAndNumber;
  const originalInsertAgreementAcceptance =
    agreementModel.insertAgreementAcceptance;
  const originalCompleteStep6 = agreementModel.completeStep6;
  const originalUpdateCompletedStepsCount =
    agreementModel.updateCompletedStepsCount;

  let committed = false;
  let rolledBack = false;
  let step6Completed = false;
  let acceptanceInserted = false;

  const mockConnection = {
    beginTransaction: async () => {},
    commit: async () => {
      committed = true;
    },
    rollback: async () => {
      rolledBack = true;
    },
    release: () => {},
  };

  agreementModel.getConnection = async () => mockConnection;

  agreementModel.findActiveUserForUpdate = async () => ({
    id: 1,
    status: "active",
  });

  agreementModel.findCasesByUserIdForUpdate = async () => [
    {
      id: 42,
      user_id: 1,
      status: "pending",
      steps_completed: 5,
    },
  ];

  agreementModel.findStepByCaseIdAndNumber = async (
    connection,
    caseId,
    stepNumber,
  ) => {
    if (stepNumber === 5) {
      return {
        id: 105,
        case_id: 42,
        step_number: 5,
        status: "completed",
      };
    }

    if (stepNumber === 6) {
      return {
        id: 106,
        case_id: 42,
        step_number: 6,
        status: "pending",
      };
    }

    return null;
  };

  agreementModel.insertAgreementAcceptance = async () => {
    acceptanceInserted = true;
    return true;
  };

  agreementModel.completeStep6 = async () => {
    step6Completed = true;
    return true;
  };

  agreementModel.updateCompletedStepsCount = async () => 6;

  try {
    await assert.rejects(
      () =>
        agreementService.acceptAgreement(1, {
          accepted: true,
          agreementCode: "PAYTEAM_CUSTOMER_AGREEMENT",
          agreementVersion: "draft-1",
        }),
      (err) => err.code === "AGREEMENT_NOT_CONFIGURED",
    );

    assert.equal(committed, false);
    assert.equal(rolledBack, false);
    assert.equal(step6Completed, false);
    assert.equal(acceptanceInserted, false);
  } finally {
    agreementModel.getConnection = originalGetConnection;
    agreementModel.findActiveUserForUpdate = originalFindActiveUserForUpdate;
    agreementModel.findCasesByUserIdForUpdate =
      originalFindCasesByUserIdForUpdate;
    agreementModel.findStepByCaseIdAndNumber =
      originalFindStepByCaseIdAndNumber;
    agreementModel.insertAgreementAcceptance =
      originalInsertAgreementAcceptance;
    agreementModel.completeStep6 = originalCompleteStep6;
    agreementModel.updateCompletedStepsCount =
      originalUpdateCompletedStepsCount;
  }
});

test("agreement.service: rejects agreement acceptance before reading KYC state", async () => {
  const originalGetConnection = agreementModel.getConnection;
  const originalFindActiveUserForUpdate =
    agreementModel.findActiveUserForUpdate;
  const originalFindCasesByUserIdForUpdate =
    agreementModel.findCasesByUserIdForUpdate;

  let rolledBack = false;

  const mockConnection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {
      rolledBack = true;
    },
    release: () => {},
  };

  agreementModel.getConnection = async () => mockConnection;
  agreementModel.findActiveUserForUpdate = async () => ({
    id: 1,
    status: "active",
  });
  agreementModel.findCasesByUserIdForUpdate = async () => [
    {
      id: 42,
      user_id: 1,
      status: "submitted", // already submitted!
      steps_completed: 6,
    },
  ];

  try {
    await assert.rejects(
      async () => {
        await agreementService.acceptAgreement(1, { accepted: true });
      },
      (err) => {
        assert.equal(err.code, "AGREEMENT_NOT_CONFIGURED");
        return true;
      },
    );
    assert.equal(rolledBack, false);
  } finally {
    agreementModel.getConnection = originalGetConnection;
    agreementModel.findActiveUserForUpdate = originalFindActiveUserForUpdate;
    agreementModel.findCasesByUserIdForUpdate =
      originalFindCasesByUserIdForUpdate;
  }
});
