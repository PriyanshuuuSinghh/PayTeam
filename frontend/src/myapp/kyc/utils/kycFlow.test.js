import assert from "node:assert/strict";
import { test } from "node:test";
import { interpretKycStatus } from "./kycFlow.js";

const pending = (completedSteps) => ({ hasCase: true, status: "pending", completedSteps });

test("DigiLocker return displays verified Aadhaar for review before PAN", () => {
  assert.deepEqual(interpretKycStatus(pending([1, 2]), { reviewAadhaar: true }), {
    status: "pending", view: "wizard", completedSteps: [1, 2], currentStep: 2,
  });
  assert.equal(interpretKycStatus(pending([1, 2])).currentStep, 3);
});

test("Aadhaar review marker cannot bypass verification or reopen later progress", () => {
  const review = { reviewAadhaar: true };
  assert.equal(interpretKycStatus(pending([]), review).currentStep, 1);
  assert.equal(interpretKycStatus(pending([2]), review).currentStep, 1);
  assert.equal(interpretKycStatus(pending([1]), review).currentStep, 2);
  assert.deepEqual(interpretKycStatus(pending([1]), review).completedSteps, [1]);
  assert.equal(interpretKycStatus(pending([1, 2, 3]), review).currentStep, 4);
  assert.equal(interpretKycStatus({ hasCase: false }, review).currentStep, 1);
  for (const [status, view] of [["approved", "approved"], ["submitted", "submitted"], ["rejected", "rejected"]]) {
    assert.equal(interpretKycStatus({ ...pending([1, 2]), status }, review).view, view);
  }
});
