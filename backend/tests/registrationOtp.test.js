import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/modules/auth/setupEnv.js";
import bcrypt from "bcryptjs";
import authModel from "../src/modules/auth/auth.model.js";
import authService from "../src/modules/auth/auth.service.js";
import registrationOtpStore from "../src/modules/auth/registrationOtpStore.js";
import { validateRegistrationOtp, validateResendRegistrationOtp } from "../src/modules/auth/auth.validator.js";

const details = {
  name: "Example Customer",
  email: "new@example.test",
  mobile: "+919876543210",
  password: "unit-test-password",
};
const registrationToken = "a".repeat(43);
const challenge = { registrationToken, mobile: details.mobile, otp: "123456" };

function development(t) {
  const previous = { ...process.env };
  Object.assign(process.env, { APP_ENV: "development", NODE_ENV: "development", DB_HOST: "127.0.0.1", PAYTEAM_REGISTRATION_CONSOLE_OTP: "true" });
  delete process.env.MOBIROUTE_REGISTRATION_TEMPLATE_ID;
  delete process.env.MOBIROUTE_REGISTRATION_OTP_TEMPLATE;
  t.after(() => { process.env = previous; });
  t.mock.method(console, "info", () => {});
}

test("registration requests an OTP but does not create a customer", async (t) => {
  development(t);
  t.mock.method(authModel, "checkRegistrationDuplicate", async () => null);
  const create = t.mock.method(authModel, "registerCustomer", async () => ({ id: 1 }));
  t.mock.method(registrationOtpStore, "issue", async (stored) => {
    assert.equal(stored.email, details.email);
    assert.equal(stored.mobile, details.mobile);
    assert.equal(stored.password, undefined);
    assert.ok(await bcrypt.compare(details.password, stored.passwordHash));
    return challenge;
  });
  t.mock.method(registrationOtpStore, "confirmDelivery", async () => 299);
  const result = await authService.register(details);
  assert.deepEqual(result, {
    otpRequired: true, registrationToken, expiresIn: 299,
    resendAfter: 30, deliveryMode: "development_console",
  });
  assert.equal(create.mock.callCount(), 0);
});

test("registration rejects an already existing account before issuing OTP", async (t) => {
  t.mock.method(authModel, "checkRegistrationDuplicate", async () => ({ id: 1 }));
  const issue = t.mock.method(registrationOtpStore, "issue", async () => challenge);
  await assert.rejects(authService.register(details), { statusCode: 409 });
  assert.equal(issue.mock.callCount(), 0);
});

test("only a verified registration challenge creates a customer", async (t) => {
  const { password, ...identity } = details;
  const stored = { ...identity, passwordHash: await bcrypt.hash(password, 4) };
  const verify = t.mock.method(registrationOtpStore, "verify", async () => null);
  const create = t.mock.method(authModel, "registerCustomer", async (input) => {
    assert.deepEqual(input, { ...stored, mobileVerified: true });
    return { id: 1 };
  });
  await assert.rejects(authService.verifyRegistrationOtp({ registrationToken, otp: "000000" }), {
    code: "INVALID_REGISTRATION_OTP",
  });
  assert.equal(create.mock.callCount(), 0);
  verify.mock.mockImplementationOnce(async () => stored);
  assert.deepEqual(await authService.verifyRegistrationOtp({ registrationToken, otp: challenge.otp }), { id: 1 });
  await assert.rejects(authService.verifyRegistrationOtp({ registrationToken, otp: challenge.otp }), {
    code: "INVALID_REGISTRATION_OTP",
  });
  assert.equal(create.mock.callCount(), 1);
});

test("registration resend respects storage limits and requires delivery confirmation", async (t) => {
  development(t);
  const resend = t.mock.method(registrationOtpStore, "resend", async () => ({ rateLimited: true }));
  const confirm = t.mock.method(registrationOtpStore, "confirmDelivery", async () => 0);
  await assert.rejects(authService.resendRegistrationOtp({ registrationToken }), { statusCode: 429 });
  assert.equal(confirm.mock.callCount(), 0);
  resend.mock.mockImplementation(async () => challenge);
  await assert.rejects(authService.resendRegistrationOtp({ registrationToken }), { code: "INVALID_REGISTRATION_OTP" });
  assert.equal(confirm.mock.callCount(), 1);
});

test("registration OTP validators reject foreign fields and malformed credentials", () => {
  for (const [validator, body] of [
    [validateRegistrationOtp, { registrationToken, otp: "12345" }],
    [validateRegistrationOtp, { registrationToken, otp: "123456", password: "x" }],
    [validateResendRegistrationOtp, { registrationToken: "invalid" }],
    [validateResendRegistrationOtp, { registrationToken, mobile: details.mobile }],
  ]) {
    let error;
    validator({ body }, {}, (value) => { error = value; });
    assert.equal(error?.statusCode, 400);
  }
  const request = { body: { registrationToken, otp: "123456" } };
  validateRegistrationOtp(request, {}, (error) => assert.equal(error, undefined));
  assert.deepEqual(request.validatedBody, request.body);
});
