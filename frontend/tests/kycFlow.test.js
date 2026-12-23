import assert from "node:assert/strict";
import { test } from "node:test";
import { approvedKycFromProfile, interpretKycOverview, interpretKycStatus } from "../src/myapp/kyc/utils/kycFlow.js";

const pending = (completedSteps) => ({ hasCase: true, status: "pending", completedSteps });

test("DigiLocker return displays verified Aadhaar for review before PAN", () => {
  assert.deepEqual(interpretKycStatus(pending([1, 2]), { reviewAadhaar: true }), {
    status: "pending", view: "wizard", completedSteps: [1, 2], currentStep: 2,
  });
  assert.equal(interpretKycStatus(pending([1, 2])).currentStep, 3);
  const data = { ...pending([1, 2]), submission: { status: "pending" } };
  assert.equal(interpretKycOverview(data, { reviewAadhaar: true }).state.currentStep, 2);
  assert.equal(interpretKycOverview(data).state.currentStep, 3);
});

test("Aadhaar review marker cannot bypass verification or reopen later progress", () => {
  const review = { reviewAadhaar: true };
  assert.equal(interpretKycStatus(pending([]), review).currentStep, 1);
  assert.equal(interpretKycStatus(pending([2]), review).currentStep, 1);
  assert.equal(interpretKycStatus(pending([1]), review).currentStep, 2);
  assert.deepEqual(interpretKycStatus(pending([1]), review).completedSteps, [1]);
  assert.equal(interpretKycStatus(pending([1, 2, 3]), review).currentStep, 4);
  assert.equal(interpretKycStatus(pending([1, 2, 4]), review).currentStep, 3);
  assert.equal(interpretKycStatus({ hasCase: false }, review).currentStep, 1);
  for (const [status, view] of [["approved", "approved"], ["submitted", "submitted"], ["rejected", "rejected"]]) {
    assert.equal(interpretKycStatus({ ...pending([1, 2]), status }, review).view, view);
  }
});

test("new customers need no additional bank or media reads", () => {
  const overview = interpretKycOverview({ hasCase: false, submission: null });
  assert.equal(overview.state.currentStep, 1);
  assert.equal(overview.loadMedia, false);
});

test("pending customers restore media only after bank verification", () => {
  for (const steps of [[1, 2, 3], [1, 2, 3, 4]]) {
    const overview = interpretKycOverview({
      hasCase: true, status: "pending", completedSteps: steps,
      submission: { status: "pending" },
    });
    assert.equal(overview.loadMedia, steps.length === 4);
  }
});

test("approved, submitted and rejected cases do not request bank or media", () => {
  for (const status of ["approved", "submitted", "under_review", "rejected"]) {
    const overview = interpretKycOverview({
      hasCase: true, status, completedSteps: [1, 2, 3, 4, 5, 6, 7],
      submission: { status },
    });
    assert.equal(overview.loadMedia, false);
  }
});

test("missing or conflicting submission status fails closed", () => {
  for (const submission of [undefined, null, { status: "approved" }]) {
    assert.throws(() => interpretKycOverview({
      hasCase: true, status: "pending", completedSteps: [1], submission,
    }, { reviewAadhaar: true }), /KYC review status changed/);
  }
});


test("approved authenticated profile supplies workspace KYC without a status read", () => {
  const profile = { status: "approved", steps_completed: 7, completedSteps: [1, 2, 3, 4, 5, 6, 7], currentStep: null };
  assert.deepEqual(approvedKycFromProfile(profile), {
    status: "approved", view: "approved", completedSteps: [1, 2, 3, 4, 5, 6, 7], currentStep: null,
  });
  for (const status of ["completed", "verified"]) {
    assert.equal(approvedKycFromProfile({ ...profile, status }).view, "approved");
  }
});

test("incomplete, rejected or missing profiles cannot bypass the workspace status read", () => {
  for (const profile of [null, undefined, {}, { status: "pending", completedSteps: [1, 2] },
    { status: "submitted" }, { status: "under_review" }, { status: "rejected" }, { status: "unknown" }]) {
    assert.equal(approvedKycFromProfile(profile), null);
  }
});

test("resuming a pending submission checks current terms even when step 6 was completed", () => {
  const completedSteps = [1, 2, 3, 4, 5, 6];
  const { state } = interpretKycOverview({ ...pending(completedSteps), submission: { status: "pending" } });
  assert.equal(state.currentStep, 6);
  assert.deepEqual(state.completedSteps, completedSteps);
});
