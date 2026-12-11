import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import ApiError from "../../../utils/ApiError.js";
import { getAuthConfig } from "../../../config/auth.js";
import authModel from "../auth.model.js";
import { withDatabase } from "../auth.service.js";
import recoveryDelivery from "../recoveryDelivery.js";
import passwordRecoveryModel from "./passwordRecovery.model.js";

const AUTH_CONFIG = getAuthConfig();

const RECOVERY_MESSAGE =
  "If the account exists and recovery delivery is available, instructions will be sent.";

const RESET_OTP_TTL_MINUTES = 5;

function hashResetOtp(token, otp) {
  return crypto
    .createHmac("sha256", AUTH_CONFIG.secret)
    .update(`payteam:password-reset:otp:${token}:${otp}`)
    .digest("hex");
}

function resetOtpAttemptBucket(tokenHash) {
  return crypto
    .createHash("sha256")
    .update(`payteam:password-reset:otp-attempts:${tokenHash}`)
    .digest("hex");
}

async function forgotPassword({ identifier, type = "email" }) {
  const channel = "mobile";
  const localDevelopment = recoveryDelivery.usesDevelopmentConsole(channel);
  const genericResponse = { message: RECOVERY_MESSAGE };

  // In development, recoveryDelivery logs the OTP locally.
  // In other environments, a configured provider is required.
  if (!localDevelopment && !recoveryDelivery.isConfigured(channel)) {
    return genericResponse;
  }

  const user = await withDatabase(() =>
    authModel.findUserByIdentifier(identifier, type),
  );

  if (!user) {
    if (localDevelopment) {
      if (type === "mobile") {
        throw new ApiError(404, "No mobile number found.", "RECOVERY_MOBILE_NOT_FOUND");
      }
      throw new ApiError(404, "No email found.", "RECOVERY_EMAIL_NOT_FOUND");
    }
    return genericResponse;
  }

  const destination = user.mobile;
  if (!destination || user.status !== "active") {
    if (localDevelopment) {
      const message = user.status !== "active"
        ? "This account is inactive."
        : "This account has no registered mobile number for password recovery.";
      throw new ApiError(403, message, "RECOVERY_ACCOUNT_INELIGIBLE");
    }
    return genericResponse;
  }

  const config = getAuthConfig();

  const token = crypto.randomBytes(32).toString("base64url");

  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

  const otpHash = hashResetOtp(token, otp);

  const expiresAt = await withDatabase(() =>
    passwordRecoveryModel.createPasswordReset({
      userId: user.id,
      channel,
      destination,
      version: user.token_version,
      tokenHash,
      otpHash,
      ttlMinutes: config.resetTokenTtlMinutes,
      otpTtlMinutes: RESET_OTP_TTL_MINUTES,
    }),
  );
  if (!expiresAt) {
    if (localDevelopment) {
      throw new ApiError(409, "Account details changed. Request a new OTP.", "RECOVERY_ACCOUNT_CHANGED");
    }
    return genericResponse;
  }

  try {
    await recoveryDelivery.sendPasswordReset({
      destination,
      type: channel,
      token,
      otp,
      expiresAt,
    });
  } catch {
    await passwordRecoveryModel.invalidatePasswordReset(tokenHash).catch(() => {});
    if (localDevelopment) {
      throw new ApiError(503, "Could not generate a recovery OTP. Try again.", "SERVICE_UNAVAILABLE");
    }
    return genericResponse;
  }

  return localDevelopment
    ? { message: "Recovery code generated. Check the backend terminal.", developmentResetToken: token }
    : genericResponse;
}

async function resetPassword({ token, otp, password }) {
  const config = getAuthConfig();

  // Defense-in-depth validation. The request validator also checks this.
  if (
    typeof password !== "string" ||
    password.length < config.passwordMinLength ||
    Buffer.byteLength(password, "utf8") > 72
  ) {
    throw new ApiError(
      400,
      typeof password !== "string" || !password
        ? "Password is required"
        : password.length < config.passwordMinLength
          ? `Password must contain at least ${config.passwordMinLength} characters`
          : "Password must not exceed 72 bytes",
      "VALIDATION_ERROR",
    );
  }

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

  const otpHash = hashResetOtp(token, otp);

  const attemptBucketHash = resetOtpAttemptBucket(tokenHash);

  const validCredentials = await withDatabase(() =>
    passwordRecoveryModel.checkPasswordResetCredentials({
      tokenHash,
      otpHash,
      attemptBucketHash,
    }),
  );

  if (!validCredentials) {
    throw new ApiError(
      400,
      "Invalid or expired password reset credentials",
      "INVALID_RESET_CREDENTIALS",
    );
  }

  const passwordHash = await bcrypt.hash(password, config.bcryptSaltRounds);

  const account = await withDatabase(() =>
    passwordRecoveryModel.consumePasswordReset({
      tokenHash,
      otpHash,
      attemptBucketHash,
      passwordHash,
    }),
  );

  if (!account) {
    throw new ApiError(
      400,
      "Invalid or expired password reset credentials",
      "INVALID_RESET_CREDENTIALS",
    );
  }

  await recoveryDelivery.sendPasswordChanged(account).catch(() => {});

  return {
    message: "Password reset successfully",
  };
}

export default { forgotPassword, resetPassword };
