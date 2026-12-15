import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import pool from "../../config/db.js";
import { getAuthConfig } from "../../config/auth.js";
import {
  isValidMobile,
  normalizeEmail,
  normalizeMobile,
} from "../../utils/validationHelper.js";
import ApiError from "../../utils/ApiError.js";
import userModel from "../users/user.model.js";
import {
  invalidateUserResetCredentials,
  recordAccountSecurityEvent,
  updatePasswordHash,
} from "./auth.model.js";
import {
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_SECONDS,
  TTL_SECONDS,
} from "./loginOtpStore.js";
import {
  createMobirouteOtpSender,
  hasMobiroutePurposeConfig,
} from "./mobirouteLoginSms.js";
import recoveryDelivery from "./recoveryDelivery.js";

const MAX_RESENDS = 3;
const invalidOtp = () =>
  new ApiError(
    400,
    "Invalid or expired verification code.",
    "ADMIN_OTP_INVALID",
  );
const duplicateContact = () =>
  new ApiError(
    409,
    "The email or mobile number already belongs to another account.",
    "DUPLICATE_ENTRY",
  );
const unavailable = () =>
  new ApiError(
    503,
    "SMS could not be confirmed. Check access to your registered mobile and try again.",
    "ADMIN_SMS_UNAVAILABLE",
  );
const limited = () =>
  new ApiError(
    429,
    "Wait before requesting another code. If the resend limit is reached, start again after expiry.",
    "RATE_LIMITED",
  );

function digest(...parts) {
  return crypto
    .createHmac("sha256", getAuthConfig().secret)
    .update(JSON.stringify(["payteam:admin-account-otp", ...parts]))
    .digest("hex");
}

function equals(a, b) {
  return (
    typeof a === "string" &&
    a.length === b.length &&
    crypto.timingSafeEqual(Buffer.from(a, "ascii"), Buffer.from(b, "ascii"))
  );
}

function changeHash(purpose, id, changes) {
  const canonical = Object.keys(changes)
    .sort()
    .map((key) => [key, changes[key]]);
  return digest("change", purpose, id, canonical);
}

function senderFor(purpose) {
  const smsPurpose = purpose === "profile" ? "adminProfile" : "adminPassword";
  try {
    if (hasMobiroutePurposeConfig(smsPurpose))
      return createMobirouteOtpSender({ purpose: smsPurpose });
    if (process.env.MOBIROUTE_ADMIN_ACCOUNT_REUSE_LOGIN_TEMPLATE === "true") {
      return createMobirouteOtpSender({ purpose: "login" });
    }
  } catch {
    throw unavailable();
  }
  throw unavailable();
}

async function transaction(operation) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const value = await operation(connection);
    await connection.commit();
    return value;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      connection.destroy();
    }
    if (error?.code === "ER_DUP_ENTRY") throw duplicateContact();
    throw error;
  } finally {
    connection.release();
  }
}

async function lockAdmin(connection, { id, version }) {
  const [[user]] = await connection.execute(
    "SELECT id, role_id, status, token_version, password_hash, email, mobile, email_verified_at, mobile_verified_at FROM users WHERE id = ? FOR UPDATE",
    [id],
  );
  if (
    !user ||
    user.status !== "active" ||
    Number(user.role_id) !== 1 ||
    user.token_version !== version
  ) {
    throw new ApiError(
      401,
      "Your admin session has changed. Sign in again.",
      "UNAUTHORIZED",
    );
  }
  const mobile = normalizeMobile(user.mobile);
  if (!isValidMobile(mobile)) {
    throw new ApiError(
      400,
      "A valid current registered mobile is required. Contact support if you cannot access it.",
      "ADMIN_MOBILE_REQUIRED",
    );
  }
  return { ...user, mobile };
}

async function lockChallenge(connection, id, purpose) {
  const [[row]] = await connection.execute(
    "SELECT challenge_hash, change_hash, destination_hash, otp_hash, token_version_snapshot, attempts, resend_count, accepted_at, consumed_at, " +
      "GREATEST(0, CEIL(TIMESTAMPDIFF(MICROSECOND, UTC_TIMESTAMP(3), expires_at) / 1000000)) AS ttl, " +
      "TIMESTAMPDIFF(SECOND, attempted_at, UTC_TIMESTAMP(3)) AS seconds_since_send " +
      "FROM admin_account_otp_challenges WHERE user_id = ? AND purpose = ? FOR UPDATE",
    [id, purpose],
  );
  return row;
}

function checkChallenge(row, user, purpose, challengeId) {
  if (
    !row ||
    row.consumed_at ||
    Number(row.ttl) <= 0 ||
    row.attempts >= MAX_ATTEMPTS ||
    row.token_version_snapshot !== user.token_version ||
    !equals(
      row.challenge_hash,
      digest("id", purpose, String(user.id), challengeId),
    ) ||
    !equals(row.destination_hash, digest("mobile", user.mobile))
  )
    throw invalidOtp();
}

function effectiveProfileChanges(user, fields) {
  const changes = { ...fields };
  if (
    changes.email !== undefined &&
    changes.email === normalizeEmail(user.email)
  )
    delete changes.email;
  if (changes.mobile !== undefined && changes.mobile === user.mobile)
    delete changes.mobile;
  return changes;
}

async function checkContacts(connection, user, changes) {
  if (changes.email === undefined && changes.mobile === undefined) return;
  const duplicate = await userModel.checkDuplicateUser(
    {
      email: changes.email ?? null,
      mobile: changes.mobile ?? null,
      excludeUserId: user.id,
    },
    connection,
  );
  if (duplicate) throw duplicateContact();
}

async function applyProfile(connection, user, fields) {
  const changes = effectiveProfileChanges(user, fields);
  await checkContacts(connection, user, changes);
  if (Object.keys(changes).length)
    await userModel.updateUserFields(user.id, changes, connection);
  const contacts = ["email", "mobile"].filter(
    (type) => changes[type] !== undefined,
  );
  if (contacts.length) {
    await invalidateUserResetCredentials(connection, user.id);
    await recordAccountSecurityEvent(connection, {
      actorId: user.id,
      targetId: user.id,
      eventType: "contacts_changed",
    });
  }
  return {
    sessionsRevoked: contacts.length > 0,
    notices: contacts
      .filter((type) => user[type + "_verified_at"])
      .map((type) => ({ type, destination: user[type] })),
  };
}

async function sendChallenge(
  sender,
  id,
  purpose,
  challengeId,
  mobile,
  otp,
  expiresIn,
) {
  const started = performance.now();
  try {
    await sender({ mobile, otp });
  } catch {
    throw unavailable();
  }
  const [result] = await pool.execute(
    "UPDATE admin_account_otp_challenges SET accepted_at = UTC_TIMESTAMP(3) " +
      "WHERE user_id = ? AND purpose = ? AND challenge_hash = ? AND otp_hash = ? " +
      "AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP(3)",
    [
      id,
      purpose,
      digest("id", purpose, id, challengeId),
      digest("code", purpose, id, challengeId, otp),
    ],
  );
  if (result.affectedRows !== 1) throw invalidOtp();
  return {
    challengeId,
    maskedMobile: "••••••" + mobile.slice(-4),
    expiresIn: Math.max(
      0,
      expiresIn - Math.ceil((performance.now() - started) / 1000),
    ),
    resendAfter: RESEND_COOLDOWN_SECONDS,
  };
}

async function requestCode(account, purpose, changes) {
  const { id } = account;
  const challengeId = crypto.randomBytes(32).toString("base64url");
  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const { mobile, sender } = await transaction(async (connection) => {
    const user = await lockAdmin(connection, account);
    if (purpose === "password") {
      if (
        !(await bcrypt.compare(changes.currentPassword, user.password_hash))
      ) {
        throw new ApiError(
          400,
          "Current password is incorrect.",
          "CURRENT_PASSWORD_INVALID",
        );
      }
    } else {
      const effective = effectiveProfileChanges(user, changes);
      if (!Object.keys(effective).length)
        throw new ApiError(
          400,
          "Enter a profile change first.",
          "VALIDATION_ERROR",
        );
      await checkContacts(connection, user, effective);
    }
    const sender = senderFor(purpose);
    const prior = await lockChallenge(connection, id, purpose);
    if (
      prior &&
      !prior.consumed_at &&
      prior.seconds_since_send < RESEND_COOLDOWN_SECONDS
    )
      throw limited();
    await connection.execute(
      "INSERT INTO admin_account_otp_challenges " +
        "(user_id, purpose, challenge_hash, change_hash, destination_hash, otp_hash, token_version_snapshot, expires_at, attempted_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)), UTC_TIMESTAMP(3)) " +
        "ON DUPLICATE KEY UPDATE challenge_hash = VALUES(challenge_hash), change_hash = VALUES(change_hash), " +
        "destination_hash = VALUES(destination_hash), otp_hash = VALUES(otp_hash), token_version_snapshot = VALUES(token_version_snapshot), " +
        "expires_at = VALUES(expires_at), attempted_at = VALUES(attempted_at), attempts = 0, resend_count = 0, accepted_at = NULL, consumed_at = NULL",
      [
        id,
        purpose,
        digest("id", purpose, id, challengeId),
        changeHash(purpose, id, changes),
        digest("mobile", user.mobile),
        digest("code", purpose, id, challengeId, otp),
        user.token_version,
        TTL_SECONDS,
      ],
    );
    return { mobile: user.mobile, sender };
  });
  return sendChallenge(
    sender,
    id,
    purpose,
    challengeId,
    mobile,
    otp,
    TTL_SECONDS,
  );
}

async function resendCode(account, purpose, challengeId) {
  const { id } = account;
  const { mobile, sender, otp, expiresIn } = await transaction(
    async (connection) => {
      const user = await lockAdmin(connection, account);
      const row = await lockChallenge(connection, id, purpose);
      checkChallenge(row, user, purpose, challengeId);
      if (
        row.seconds_since_send < RESEND_COOLDOWN_SECONDS ||
        row.resend_count >= MAX_RESENDS
      )
        throw limited();
      const sender = senderFor(purpose);
      let otp;
      let hash;
      do {
        otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
        hash = digest("code", purpose, id, challengeId, otp);
      } while (equals(row.otp_hash, hash));
      await connection.execute(
        "UPDATE admin_account_otp_challenges SET otp_hash = ?, attempted_at = UTC_TIMESTAMP(3), " +
          "resend_count = resend_count + 1, accepted_at = NULL WHERE user_id = ? AND purpose = ?",
        [hash, id, purpose],
      );
      return { mobile: user.mobile, sender, otp, expiresIn: Number(row.ttl) };
    },
  );
  return sendChallenge(
    sender,
    id,
    purpose,
    challengeId,
    mobile,
    otp,
    expiresIn,
  );
}

async function verifyCode(account, purpose, { challengeId, otp, changes }) {
  const { id } = account;
  const result = await transaction(async (connection) => {
    const user = await lockAdmin(connection, account);
    const row = await lockChallenge(connection, id, purpose);
    checkChallenge(row, user, purpose, challengeId);
    if (!row.accepted_at) throw invalidOtp();
    if (
      !equals(row.change_hash, changeHash(purpose, id, changes)) ||
      !equals(row.otp_hash, digest("code", purpose, id, challengeId, otp))
    ) {
      await connection.execute(
        "UPDATE admin_account_otp_challenges SET attempts = attempts + 1 WHERE user_id = ? AND purpose = ?",
        [id, purpose],
      );
      return null;
    }
    const [used] = await connection.execute(
      "UPDATE admin_account_otp_challenges SET consumed_at = UTC_TIMESTAMP(3) " +
        "WHERE user_id = ? AND purpose = ? AND expires_at > UTC_TIMESTAMP(3)",
      [id, purpose],
    );
    if (used.affectedRows !== 1) throw invalidOtp();
    if (purpose === "profile") return applyProfile(connection, user, changes);
    const hash = await bcrypt.hash(
      changes.newPassword,
      getAuthConfig().bcryptSaltRounds,
    );
    if (!(await updatePasswordHash(connection, id, hash)))
      throw new Error("Admin password update failed");
    return { sessionsRevoked: true, notices: [] };
  });
  if (!result) throw invalidOtp();
  await Promise.allSettled(
    result.notices.map((notice) => recoveryDelivery.sendContactChanged(notice)),
  );
  return { sessionsRevoked: result.sessionsRevoked };
}

export { requestCode, resendCode, verifyCode };
