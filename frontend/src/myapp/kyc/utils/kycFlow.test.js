import assert from "node:assert/strict";
import { test } from "node:test";
import { interpretKycOverview } from "./kycFlow.js";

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
    }), /KYC review status changed/);
  }
});
