import assert from "node:assert/strict";
import test from "node:test";
import {
  canAffordVerificationFee,
  assertVerificationBilling,
} from "../src/modules/payments/payout/beneficiaries/verification/dmtVerificationBilling.js";

test("the retired fee waiver cannot enable unbilled verification", () => {
  for (const APP_ENV of ["development", "test", "production"]) {
    assert.throws(() => assertVerificationBilling({ APP_ENV, DMT_DEV_VERIFICATION_FEE_WAIVER: "true" }), /prohibited/);
  }
});

test("the preflight balance check uses exact integer paise", () => {
  assert.equal(canAffordVerificationFee("0.00", "450"), false);
  assert.equal(canAffordVerificationFee("4.50", "450"), true);
  assert.equal(canAffordVerificationFee("4.49", "450"), false);
  assert.equal(canAffordVerificationFee("0.00", "0"), true);
  assert.equal(canAffordVerificationFee("1.235", "100"), false);
});
