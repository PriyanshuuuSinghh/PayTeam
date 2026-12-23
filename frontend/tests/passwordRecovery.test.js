import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isResetToken, readRecoveryResponse, validateRecoveryPassword, confirmPasswordReset, confirmRecoveryOtp,
} from "../src/pages/auth/passwordRecovery.js";
const token = "A".repeat(43);
test("OTP recovery requires a server-issued opaque challenge", () => {
  assert.deepEqual(readRecoveryResponse({ success: true, data: { resetToken: token } }), { step: "otp", token });
  assert.throws(() => readRecoveryResponse({ success: true, data: null }));
  assert.throws(() => readRecoveryResponse({ success: false }));
});
test("recovery accepts only a real-format reset token", () => {
  assert.deepEqual(readRecoveryResponse({ success: true, data: { resetToken: token } }), { step: "otp", token });
  assert.throws(() => readRecoveryResponse({ success: true, data: { resetToken: "short" } }));
  assert.equal(isResetToken(token + "!"), false);
  assert.equal(isResetToken(null), false);
});
test("password recovery enforces token, OTP, confirmation and UTF-8 bcrypt limit", () => {
  const valid = { token, otp: "012345", password: "Password123", confirmation: "Password123" };
  assert.equal(validateRecoveryPassword(valid), null);
  assert.match(validateRecoveryPassword({ ...valid, token: "" }), /verification code/i);
  assert.match(validateRecoveryPassword({ ...valid, otp: "12345" }), /six-digit/);
  assert.match(validateRecoveryPassword({ ...valid, password: "123", confirmation: "123" }), /8 characters/);
  assert.match(validateRecoveryPassword({ ...valid, password: "🙂".repeat(19), confirmation: "🙂".repeat(19) }), /72 bytes/);
  assert.match(validateRecoveryPassword({ ...valid, confirmation: "different" }), /do not match/);
});
test("reset success is never shown for an unconfirmed API response", () => {
  assert.doesNotThrow(() => confirmPasswordReset({ success: true }));
  assert.throws(() => confirmPasswordReset({ success: false }));
  assert.throws(() => confirmPasswordReset(undefined));
});

test("password form opens only after explicit successful recovery OTP verification", () => {
  assert.equal(confirmRecoveryOtp({ success: true }), "reset");
  for (const response of [undefined, {}, { success: false }, { success: "true" }])
    assert.throws(() => confirmRecoveryOtp(response));
});
