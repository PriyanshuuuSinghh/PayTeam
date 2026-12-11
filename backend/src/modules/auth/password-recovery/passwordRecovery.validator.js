import ApiError from "../../../utils/ApiError.js";
import { getAuthConfig } from "../../../config/auth.js";
import { isValidMobile, normalizeMobile } from "../../../utils/validationHelper.js";
import { bodyObject, normalizeIdentifier, rejectUnknownKeys } from "../auth.validator.js";

function normalizeRecoveryIdentifier(value) {
  if (typeof value === "string" && isValidMobile(value)) {
    return { identifier: normalizeMobile(value), type: "mobile" };
  }
  const normalized = normalizeIdentifier(value);
  return normalized?.type === "email" ? normalized : null;
}

function validateForgotPassword(req, res, next) {
  const body = bodyObject(req);
  const normalized = normalizeRecoveryIdentifier(body.identifier);
  if (!normalized || rejectUnknownKeys(body, ["identifier"])) {
    return next(new ApiError(400, "Enter a valid email address or Indian mobile number.", "VALIDATION_ERROR"));
  }
  req.validatedBody = normalized;
  return next();
}

function validateResetPassword(req, res, next) {
  const body = bodyObject(req);
  const config = getAuthConfig();
  const errors = [];
  if (typeof body.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) {
    errors.push("A valid password reset token is required");
  }
  if (typeof body.otp !== "string" || !/^\d{6}$/.test(body.otp)) {
    errors.push("A valid 6-digit OTP is required");
  }
  if (typeof body.password !== "string" || body.password.length < config.passwordMinLength) {
    errors.push(`Password must contain at least ${config.passwordMinLength} characters`);
  } else if (Buffer.byteLength(body.password, "utf8") > 72) {
    errors.push("Password must not exceed 72 bytes");
  }
  if (rejectUnknownKeys(body, ["token", "otp", "password"])) errors.push("Unexpected request field");
  if (errors.length) return next(new ApiError(400, errors.join(", "), "VALIDATION_ERROR"));
  req.validatedBody = { token: body.token, otp: body.otp, password: body.password };
  return next();
}

export { normalizeRecoveryIdentifier, validateForgotPassword, validateResetPassword };
