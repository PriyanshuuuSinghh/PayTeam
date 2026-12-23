import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import authModel from "./auth.model.js";
import recoveryDelivery from "./recoveryDelivery.js";
import ApiError from "../../utils/ApiError.js";
import { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } from "../../config/auth.js";
import { normalizeMobile } from "../../utils/validationHelper.js";
import { isDevelopmentEnvironment } from "../../config/env.js";
import { createMobirouteLoginSender, createMobirouteOtpSender, hasMobiroutePurposeConfig } from "./mobirouteLoginSms.js";
import registrationOtpStore from "./registrationOtpStore.js";

const AUTH_CONFIG = getAuthConfig();

const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  crypto.randomBytes(32).toString("base64url"),
  AUTH_CONFIG.bcryptSaltRounds,
);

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

function authFailure() {
  return new ApiError(
    401,
    "Invalid email/mobile or password",
    "INVALID_CREDENTIALS",
  );
}

async function withAuthDependency(operation) {
  try {
    return await operation();
  } catch {
    throw new ApiError(
      503,
      "Authentication is temporarily unavailable",
      "SERVICE_UNAVAILABLE",
    );
  }
}

function safeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    mobile: user.mobile,
    shopname: user.shopname,
    address: user.address,
    state: user.state,
    city: user.city,
    pincode: user.pincode,
    role_id: user.role_id,
    company_id: user.company_id,
    parent_id: user.parent_id,
    status: user.status,
    role_name: user.role_name,
    company_name: user.company_name,
    parent_name: user.parent_name,
    kyc: user.kyc ?? null,
  };
}

function invalidRegistrationOtp() {
  return new ApiError(401, "Invalid or expired registration OTP. Start again if necessary.", "INVALID_REGISTRATION_OTP");
}

function getRegistrationOtpSender() {
  if (!hasMobiroutePurposeConfig("registration") && isDevelopmentEnvironment() &&
      process.env.PAYTEAM_REGISTRATION_CONSOLE_OTP === "true" &&
      ["localhost", "127.0.0.1", "::1"].includes(process.env.DB_HOST?.trim())) {
    return {
      deliveryMode: "development_console",
      send: async ({ otp }) => console.info(`[PayTeam DEVELOPMENT REGISTRATION OTP] ${otp}`),
    };
  }
  return { deliveryMode: "sms", send: createMobirouteOtpSender({ purpose: "registration" }) };
}

async function deliverRegistrationChallenge(sender, challenge) {
  if (!challenge) throw invalidRegistrationOtp();
  if (challenge.rateLimited) {
    throw new ApiError(429, "Please wait before requesting another registration OTP.", "RATE_LIMITED");
  }
  await withAuthDependency(() => sender.send({ mobile: challenge.mobile, otp: challenge.otp }));
  const confirmed = await withAuthDependency(() => registrationOtpStore.confirmDelivery(challenge));
  if (!confirmed) throw invalidRegistrationOtp();
  return {
    otpRequired: true,
    registrationToken: challenge.registrationToken,
    expiresIn: confirmed,
    resendAfter: 30,
    deliveryMode: sender.deliveryMode,
  };
}

async function register({ name, email, mobile, password }) {
  const duplicate = await withAuthDependency(() => authModel.checkRegistrationDuplicate({ email, mobile }));
  if (duplicate) {
    throw new ApiError(409, "An account with this email or mobile already exists", "DUPLICATE_ENTRY");
  }
  const sender = await withAuthDependency(getRegistrationOtpSender);
  const passwordHash = await bcrypt.hash(password, getAuthConfig().bcryptSaltRounds);
  const challenge = await withAuthDependency(() => registrationOtpStore.issue({ name, email, mobile, passwordHash }));
  return deliverRegistrationChallenge(sender, challenge);
}

async function verifyRegistrationOtp({ registrationToken, otp }) {
  const details = await withAuthDependency(() => registrationOtpStore.verify(registrationToken, otp));
  if (!details) throw invalidRegistrationOtp();
  try {
    return await authModel.registerCustomer({ ...details, mobileVerified: true });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "Registration is temporarily unavailable. Start registration again.", "SERVICE_UNAVAILABLE");
  }
}

async function resendRegistrationOtp({ registrationToken }) {
  const sender = await withAuthDependency(getRegistrationOtpSender);
  const challenge = await withAuthDependency(() => registrationOtpStore.resend(registrationToken));
  return deliverRegistrationChallenge(sender, challenge);
}

function getLoginOtpSender() {
  const hasSmsSettings = [
    "MOBIROUTE_USERNAME",
    "MOBIROUTE_PASSWORD",
    "MOBIROUTE_API_KEY",
    "MOBIROUTE_OTP_TEMPLATE",
  ].some((name) => process.env[name]?.trim());
  if (!hasSmsSettings && isDevelopmentEnvironment()) {
    return {
      deliveryMode: "development_console",
      send: async ({ otp }) =>
        console.info(`[PayTeam DEVELOPMENT LOGIN OTP] ${otp}`),
    };
  }
  return { deliveryMode: "sms", send: createMobirouteLoginSender() };
}

function invalidLoginOtp() {
  return new ApiError(
    401,
    "Invalid or expired login OTP. Sign in again if necessary.",
    "INVALID_LOGIN_OTP",
  );
}

async function deliverLoginChallenge(
  store,
  { send, deliveryMode },
  user,
  challenge,
) {
  await withAuthDependency(() =>
    send({ mobile: user.mobile, otp: challenge.otp }),
  );
  const confirmed = await withAuthDependency(() =>
    store.confirmDelivery(challenge),
  );
  if (!confirmed) throw invalidLoginOtp();
  return {
    otpRequired: true,
    loginToken: challenge.loginToken,
    expiresIn: challenge.expiresIn,
    deliveryMode,
  };
}

async function login({ identifier, type, password }) {
  const lookupIdentifier =
    type === "mobile" ? normalizeMobile(identifier) : identifier;

  const user = await withAuthDependency(() =>
    authModel.findUserByIdentifier(lookupIdentifier, type),
  );

  let passwordMatches = false;

  try {
    passwordMatches = await bcrypt.compare(
      password,
      user?.password_hash || DUMMY_PASSWORD_HASH,
    );
  } catch {
    passwordMatches = false;
  }

  if (
    !user ||
    user.status !== "active" ||
    !user.password_hash ||
    !passwordMatches
  ) {
    throw authFailure();
  }

  const roleId = Number(user.role_id);
// Allow email or mobile login for admins and customers.
if (![1, 2].includes(roleId))
  throw authFailure();
  const sender = await withAuthDependency(getLoginOtpSender);
  const store = authModel.getLoginOtpStore();
  const challenge = await withAuthDependency(() => store.issue(user));
  return deliverLoginChallenge(store, sender, user, challenge);
}

async function verifyLoginOtp({ loginToken, otp }, { browser = false } = {}) {
  const store = authModel.getLoginOtpStore();
  const verified = await withAuthDependency(() =>
    store.verify(loginToken, otp),
  );
  if (!verified) throw invalidLoginOtp();
  const account = await withAuthDependency(() =>
    authModel.findLoginAccountById(verified.userId),
  );
  if (
    !account ||
    ![1, 2].includes(Number(account.role_id)) ||
    account.status !== "active" ||
    !store.matchesAccount(account, verified)
  )
    throw invalidLoginOtp();
  // Keep issuance tied to the same credential read that matched the OTP binding.
  // A password write between the reads must not upgrade an old challenge.
  const version = account.token_version;
  if (!Number.isInteger(version) || version < 0 || version > 0xffffffff)
    throw invalidLoginOtp();
  const user = await withAuthDependency(() =>
    authModel.findActiveUserById(verified.userId, version, {
      includeProfile: !browser,
    }),
  );
  if (
    !user ||
    Number(user.role_id) !== Number(account.role_id) ||
    user.status !== "active"
  )
    throw invalidLoginOtp();
  return browser
    ? { subject: String(user.id), version }
    : issueAccessToken(user, version);
}

async function resendLoginOtp({ loginToken }) {
  const store = authModel.getLoginOtpStore();
  const parsed = store.parseToken(loginToken);
  if (!parsed) throw invalidLoginOtp();
  const user = await withAuthDependency(() =>
    authModel.findLoginAccountById(parsed.userId),
  );
  if (
    !user ||
    ![1, 2].includes(Number(user.role_id)) ||
    user.status !== "active"
  )
    throw invalidLoginOtp();
  const sender = await withAuthDependency(getLoginOtpSender);
  const challenge = await withAuthDependency(() =>
    store.resend(loginToken, user),
  );
  if (!challenge) throw invalidLoginOtp();
  if (challenge.rateLimited)
    throw new ApiError(
      429,
      "Please wait before resending, or sign in again",
      "RATE_LIMITED",
    );
  return deliverLoginChallenge(store, sender, user, challenge);
}

function issueAccessToken(user, version) {
  const config = getAuthConfig();
  const accessToken = jwt.sign({ ver: version }, config.secret, {
    algorithm: "HS256",
    audience: JWT_AUDIENCE,
    expiresIn: config.expiresIn,
    issuer: JWT_ISSUER,
    subject: String(user.id),
  });

  return {
    accessToken,
    tokenType: "Bearer",
    expiresIn: config.expiresIn,
    user: safeUser(user),
  };
}

async function getCurrentUser(userId, version) {
  const user = await withAuthDependency(() =>
    authModel.findActiveUserById(userId, version),
  );

  if (!user) {
    throw new ApiError(401, "Invalid or expired access token", "UNAUTHORIZED");
  }

  return safeUser(user);
}

async function forgotPassword({ identifier, type = "email" }) {
  const channel = "mobile";
  const localDevelopment = recoveryDelivery.usesDevelopmentConsole(channel);
  const genericResponse = (token) => ({
    message: RECOVERY_MESSAGE,
    resetToken: token ?? crypto.randomBytes(32).toString("base64url"),
  });

  // In development, recoveryDelivery logs the OTP locally.
  // In other environments, a configured provider is required.
  if (!localDevelopment && !recoveryDelivery.isConfigured(channel)) {
    return genericResponse();
  }

  const user = await withAuthDependency(() =>
    authModel.findUserByIdentifier(identifier, type),
  );

  if (user?.status !== "active" || !user.mobile || !user.mobile_verified_at) {
    return genericResponse();
  }
  const destination = user.mobile;

  const config = getAuthConfig();

  const token = crypto.randomBytes(32).toString("base64url");

  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

  const otpHash = hashResetOtp(token, otp);

  const expiresAt = await withAuthDependency(() =>
    authModel.createPasswordReset({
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
  if (!expiresAt) return genericResponse();

  try {
    await recoveryDelivery.sendPasswordReset({
      destination,
      type: channel,
      token,
      otp,
      expiresAt,
    });
  } catch {
    await authModel.invalidatePasswordReset(tokenHash).catch(() => {});
    return genericResponse();
  }

  return genericResponse(token);
}

// Checking the OTP only advances the UI. The final reset still checks both
// credentials and consumes them under the existing account/credential locks.
async function verifyRecoveryOtp({ token, otp }) {
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const valid = await withAuthDependency(() =>
    authModel.checkPasswordResetCredentials({
      tokenHash,
      otpHash: hashResetOtp(token, otp),
      attemptBucketHash: resetOtpAttemptBucket(tokenHash),
    }),
  );
  if (!valid) {
    throw new ApiError(400, "Invalid or expired password reset credentials", "INVALID_RESET_CREDENTIALS");
  }
  return { message: "Verification code confirmed" };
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

  const validCredentials = await withAuthDependency(() =>
    authModel.checkPasswordResetCredentials({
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

  const account = await withAuthDependency(() =>
    authModel.consumePasswordReset({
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

async function changePassword(userId, { currentPassword, newPassword }) {
  if (!userId) {
    throw new ApiError(401, "Authentication required", "UNAUTHORIZED");
  }
  const config = getAuthConfig();
  if (
    typeof newPassword !== "string" ||
    newPassword.length < config.passwordMinLength ||
    Buffer.byteLength(newPassword, "utf8") > 72
  ) {
    throw new ApiError(
      400,
      "New password does not meet the password policy",
      "VALIDATION_ERROR",
    );
  }

  let connection;
  try {
    connection = await authModel.getConnection();
    await connection.beginTransaction();
    const account = await authModel.findPasswordHashForUpdate(
      connection,
      userId,
    );
    if (!account)
      throw new ApiError(401, "Invalid or inactive user", "UNAUTHORIZED");
    if (Number(account.role_id) === 1) {
      throw new ApiError(
        403,
        "Use the Admin Profile password verification flow.",
        "ADMIN_OTP_REQUIRED",
      );
    }
    const matches = await bcrypt.compare(
      currentPassword,
      account.password_hash,
    );
    if (!matches) {
      throw new ApiError(
        400,
        "Current password is incorrect",
        "CURRENT_PASSWORD_INVALID",
      );
    }
    const passwordHash = await bcrypt.hash(
      newPassword,
      config.bcryptSaltRounds,
    );
    if (
      !(await authModel.updatePasswordHash(connection, userId, passwordHash))
    ) {
      throw new Error("Password update failed");
    }
    await connection.commit();
    return { message: "Password changed successfully" };
  } catch (error) {
    if (connection) await connection.rollback().catch(() => {});
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      503,
      "Authentication is temporarily unavailable",
      "SERVICE_UNAVAILABLE",
    );
  } finally {
    connection?.release();
  }
}

const authService = {
  register,
  verifyRegistrationOtp,
  resendRegistrationOtp,
  login,
  verifyLoginOtp,
  resendLoginOtp,
  getCurrentUser,
  forgotPassword,
  verifyRecoveryOtp,
  resetPassword,
  changePassword,
};

export {
  register,
  verifyRegistrationOtp,
  resendRegistrationOtp,
  login,
  verifyLoginOtp,
  resendLoginOtp,
  getCurrentUser,
  forgotPassword,
  verifyRecoveryOtp,
  resetPassword,
  changePassword,
};

export default authService;
