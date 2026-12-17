import assert from "node:assert/strict";
import test from "node:test";
import {
  canAffordVerificationFee,
  developmentVerificationFeeWaiver,
} from "../src/modules/payments/payout/dmtVerificationBilling.js";

test("the fee waiver is explicitly development-only and never allowed in production", () => {
  assert.equal(
    developmentVerificationFeeWaiver({
      APP_ENV: "development",
      DMT_DEV_VERIFICATION_FEE_WAIVER: "true",
    }),
    true,
  );
  assert.equal(
    developmentVerificationFeeWaiver({
      APP_ENV: "test",
      DMT_DEV_VERIFICATION_FEE_WAIVER: "true",
    }),
    true,
  );
  assert.equal(
    developmentVerificationFeeWaiver({ APP_ENV: "production" }),
    false,
  );
  assert.throws(
    () =>
      developmentVerificationFeeWaiver({
        DMT_DEV_VERIFICATION_FEE_WAIVER: "true",
      }),
    /prohibited/,
  );
  assert.throws(
    () =>
      developmentVerificationFeeWaiver({
        APP_ENV: "production",
        DMT_DEV_VERIFICATION_FEE_WAIVER: "true",
      }),
    /prohibited/,
  );
  assert.throws(
    () =>
      developmentVerificationFeeWaiver({
        APP_ENV: "development",
        NODE_ENV: "production",
        DMT_DEV_VERIFICATION_FEE_WAIVER: "true",
      }),
    /must match/,
  );
});

test("the preflight balance check uses exact integer paise", () => {
  assert.equal(canAffordVerificationFee("0.00", "450"), false);
  assert.equal(canAffordVerificationFee("4.50", "450"), true);
  assert.equal(canAffordVerificationFee("4.49", "450"), false);
  assert.equal(canAffordVerificationFee("0.00", "0"), true);
  assert.equal(canAffordVerificationFee("1.235", "100"), false);
});
