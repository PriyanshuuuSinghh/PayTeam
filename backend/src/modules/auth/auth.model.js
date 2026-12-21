import crypto from "node:crypto";
import pool from "../../config/db.js";
import userModel from "../users/user.model.js";
import ApiError from "../../utils/ApiError.js";
import { getAuthConfig } from "../../config/auth.js";
import { requireDefaultScheme } from "../scheme-management/schemeResolution.js";
import { createLoginOtpStore } from "./loginOtpStore.js";
import { persistLoginMobileVerification } from "./loginMobileVerification.js";

const SAFE_USER_FIELDS = `u.id, u.name AS name, u.email, u.mobile,
  u.role_id, u.company_id, u.parent_id AS parent_id, u.status,
  r.name AS role_name, c.name AS company_name`;
const RESET_OTP_ATTEMPT_WINDOW_START = "2000-01-01 00:00:00";
const RESET_OTP_MAX_ATTEMPTS = 5;

async function getConnection() {
  return pool.getConnection();
}

async function findPasswordHashForUpdate(connection, userId) {
  const [rows] = await connection.execute(
    `SELECT id, role_id, password_hash FROM users
      WHERE id = ? AND status = 'active'
      LIMIT 1 FOR UPDATE`,
    [userId],
  );
  return rows[0] || null;
}

async function updatePasswordHash(connection, userId, passwordHash) {
  const [result] = await connection.execute(
    "UPDATE users SET password_hash = ?, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [passwordHash, userId],
  );
  if (Number(result.affectedRows) !== 1) return false;
  await invalidateUserResetCredentials(connection, userId);
  return true;
}

async function findUserByIdentifier(identifier, type) {
  const column = type === "email" ? "email" : "mobile";
  const [rows] = await pool.execute(
    `SELECT u.id, u.email, u.mobile, u.password_hash, u.role_id,
            u.status, u.token_version, u.email_verified_at, u.mobile_verified_at
       FROM users u
      WHERE u.${column} = ?
      LIMIT 1`,
    [identifier],
  );
  return rows[0] || null;
}

async function findLoginAccountById(userId) {
  const [rows] = await pool.execute(
    `SELECT id, role_id, mobile, password_hash, token_version, status, mobile_verified_at FROM users WHERE id = ? LIMIT 1`,
    [userId],
  );
  return rows[0] || null;
}

async function checkRegistrationDuplicate(details) {
  return userModel.checkDuplicateUser(details);
}

async function registerCustomer({
  name,
  email,
  mobile,
  passwordHash,
  mobileVerified = false,
}) {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    const schemeId = await requireDefaultScheme(connection);
    const duplicate = await userModel.checkDuplicateUser(
      { email, mobile },
      connection,
    );
    if (duplicate) {
      throw new ApiError(
        409,
        "An account with this email or mobile already exists",
        "DUPLICATE_ENTRY",
      );
    }
    const userId = await userModel.insertUser(
      {
        name,
        email,
        mobile,
        passwordHash,
        roleId: 2,
        companyId: 1,
        schemeId,
        parentId: null,
      },
      connection,
    );
    if (mobileVerified) {
      await connection.execute(
        "UPDATE users SET mobile_verified_at = UTC_TIMESTAMP(3) WHERE id = ?",
        [userId],
      );
    }
    await connection.execute("INSERT INTO user_wallets (user_id) VALUES (?)", [
      userId,
    ]);
    await userModel.initKycCaseForUser({ userId, actorId: userId }, connection);
    await connection.commit();
    return { id: userId };
  } catch (error) {
    await connection.rollback().catch(() => {});
    if (error.code === "ER_DUP_ENTRY") {
      throw new ApiError(
        409,
        "An account with this email or mobile already exists",
        "DUPLICATE_ENTRY",
      );
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function findActiveUserById(
  userId,
  version,
  { includeProfile = true } = {},
) {
  if (!includeProfile) {
    const [rows] = await pool.execute(
      `SELECT u.id, u.role_id, u.status
         FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE u.id = ? AND u.status = 'active' AND u.token_version = ?
        LIMIT 1`,
      [userId, version],
    );
    return rows[0] || null;
  }

  const [rows] = await pool.execute(
    `SELECT
       ${SAFE_USER_FIELDS},
       u.shopname, u.address, u.state, u.city, u.pincode,
       p.name AS parent_name,
       u.created_at,
       k.id AS kyc_case_id,
       k.status AS kyc_status,
       k.steps_completed AS kyc_steps_completed,
       k.business_type AS kyc_business_type,
       (
         SELECT GROUP_CONCAT(ks.step_number ORDER BY ks.step_number ASC)
           FROM kyc_steps ks
          WHERE ks.case_id = k.id AND ks.status = 'completed'
       ) AS kyc_completed_steps_csv,
       (
         SELECT MIN(ks2.step_number)
           FROM kyc_steps ks2
          WHERE ks2.case_id = k.id AND ks2.status <> 'completed'
       ) AS kyc_current_step
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN companies c ON c.id = u.company_id
     LEFT JOIN users p ON p.id = u.parent_id
     LEFT JOIN kyc_cases k ON k.user_id = u.id
     WHERE u.id = ? AND u.status = 'active' AND u.token_version = ?
     LIMIT 1`,
    [userId, version],
  );

  const row = rows[0];
  if (!row) return null;

  const {
    kyc_case_id,
    kyc_status,
    kyc_steps_completed,
    kyc_business_type,
    kyc_completed_steps_csv,
    kyc_current_step,
    ...user
  } = row;

  const completedSteps = kyc_completed_steps_csv
    ? kyc_completed_steps_csv.split(",").map(Number)
    : [];

  return {
    ...user,
    kyc: kyc_case_id
      ? {
          status: kyc_status,
          steps_completed: kyc_steps_completed,
          business_type: kyc_business_type,
          completedSteps,
          currentStep: kyc_current_step ?? null,
        }
      : null,
  };
}

async function isUserActive(userId, version) {
  const [rows] = await pool.execute(
    "SELECT id FROM users WHERE id = ? AND status = 'active' AND token_version = ? LIMIT 1",
    [userId, version],
  );
  return rows.length > 0;
}

async function isAdmin(userId) {
  const [rows] = await pool.execute(
    `SELECT u.id
       FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
        AND u.status = 'active'
        AND r.id = 1
        AND r.slug = 'AD'
      LIMIT 1`,
    [userId],
  );

  return rows.length > 0;
}

async function getAdminAccess(userId, version) {
  const [[row]] = await pool.execute(
    `SELECT (r.id IS NOT NULL) AS is_admin
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id AND r.id = 1 AND r.slug = 'AD'
      WHERE u.id = ? AND u.status = 'active' AND u.token_version = ?
      LIMIT 1`,
    [userId, version],
  );
  if (!row) return "inactive";
  return Number(row.is_admin) === 1 ? "admin" : "forbidden";
}

async function incrementRateLimitCounter(
  bucketHash,
  windowStart,
  expiresAt,
  connection = pool,
) {
  await connection.execute(
    `INSERT INTO auth_rate_limits (bucket_hash, window_start, request_count, expires_at)
     VALUES (?, ?, 1, ?)
     ON DUPLICATE KEY UPDATE request_count = request_count + 1`,
    [bucketHash, windowStart, expiresAt],
  );
  const [rows] = await connection.execute(
    `SELECT request_count FROM auth_rate_limits
     WHERE bucket_hash = ? AND window_start = ? LIMIT 1`,
    [bucketHash, windowStart],
  );
  return rows[0]?.request_count || 0;
}

async function findResetTokenCandidate(connection, tokenHash) {
  const [rows] = await connection.execute(
    `SELECT user_id
       FROM auth_password_reset_tokens
      WHERE token_hash = ?
      LIMIT 1`,
    [tokenHash],
  );
  return rows[0] || null;
}

async function lockRecoveryAccount(connection, userId) {
  const [[account]] = await connection.execute(
    `SELECT id, status, token_version, email, mobile, email_verified_at, mobile_verified_at
       FROM users WHERE id = ? FOR UPDATE`,
    [userId],
  );
  return account;
}

function recoveryDestination(account, channel) {
  if (account?.status !== "active") return null;
  if (channel === "email" && account.email_verified_at) return account.email;
  if (channel === "mobile" && account.mobile_verified_at) return account.mobile;
  return null;
}

function hashDestination(channel, destination) {
  return crypto
    .createHmac("sha256", getAuthConfig().secret)
    .update(
      JSON.stringify(["payteam:recovery-destination", channel, destination]),
    )
    .digest("hex");
}

async function lockActiveResetToken(connection, userId, tokenHash) {
  const [rows] = await connection.execute(
    `SELECT id, user_id, expires_at, recovery_channel, destination_hash, token_version_snapshot
       FROM auth_password_reset_tokens
      WHERE token_hash = ?
        AND user_id = ?
        AND used_at IS NULL
        AND expires_at > UTC_TIMESTAMP()
      LIMIT 1
      FOR UPDATE`,
    [tokenHash, userId],
  );
  return rows[0] || null;
}

function secureHashEquals(storedHash, expectedHash) {
  if (
    typeof storedHash !== "string" ||
    typeof expectedHash !== "string" ||
    !/^[a-f0-9]{64}$/i.test(storedHash) ||
    !/^[a-f0-9]{64}$/i.test(expectedHash)
  ) {
    return false;
  }
  const stored = Buffer.from(storedHash, "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return (
    stored.length === expected.length &&
    crypto.timingSafeEqual(stored, expected)
  );
}

async function lockActiveResetOtp(connection, userId, resetTokenId, otpHash) {
  const [rows] = await connection.execute(
    `SELECT id, token_hash
       FROM auth_password_reset_tokens
      WHERE user_id = ?
        AND id <> ?
        AND recovery_channel IS NULL
        AND used_at IS NULL
        AND expires_at > UTC_TIMESTAMP()
      ORDER BY id
      FOR UPDATE`,
    [userId, resetTokenId],
  );
  return rows.find((row) => secureHashEquals(row.token_hash, otpHash)) || null;
}

async function getResetOtpAttemptCount(connection, attemptBucketHash) {
  const [rows] = await connection.execute(
    `SELECT request_count
       FROM auth_rate_limits
      WHERE bucket_hash = ?
        AND window_start = ?
        AND expires_at > UTC_TIMESTAMP()
      LIMIT 1
      FOR UPDATE`,
    [attemptBucketHash, RESET_OTP_ATTEMPT_WINDOW_START],
  );
  return Number(rows[0]?.request_count || 0);
}

async function invalidateUserResetCredentials(connection, userId) {
  await connection.execute(
    `UPDATE auth_password_reset_tokens
        SET used_at = UTC_TIMESTAMP()
      WHERE user_id = ?
        AND used_at IS NULL`,
    [userId],
  );
}

export async function recordAccountSecurityEvent(
  connection,
  { actorId, targetId, eventType },
) {
  await connection.execute(
    `INSERT INTO account_security_events (actor_user_id, target_user_id, event_type, outcome)
     VALUES (?, ?, ?, 'succeeded')`,
    [actorId, targetId, eventType],
  );
}

// One issuance budget per account, shared by email and mobile lookups.
async function reserveRecoveryIssue(connection, userId) {
  const config = getAuthConfig();
  const policy = config.rateLimits.forgotPassword;
  const windowMs = policy.windowSeconds * 1000;
  const start = Math.floor(Date.now() / windowMs) * windowMs;
  const sqlDate = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  const key = crypto.createHmac("sha256", config.secret)
    .update(`payteam:password-reset:issue-account:${userId}`).digest("hex");
  const count = await incrementRateLimitCounter(
    key, sqlDate(start), sqlDate(start + windowMs * 2), connection,
  );
  return Number.isSafeInteger(Number(count)) && Number(count) > 0 &&
    Number(count) <= policy.identifier;
}

async function createPasswordReset({
  userId,
  channel,
  destination,
  version,
  tokenHash,
  otpHash,
  ttlMinutes,
  otpTtlMinutes,
}) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const account = await lockRecoveryAccount(connection, userId);
    if (
      !destination ||
      recoveryDestination(account, channel) !== destination ||
      account.token_version !== version
    ) {
      await connection.commit();
      return null;
    }
    if (!(await reserveRecoveryIssue(connection, userId))) {
      await connection.commit();
      return null;
    }
    await invalidateUserResetCredentials(connection, userId);
    const [result] = await connection.execute(
      `INSERT INTO auth_password_reset_tokens
         (user_id, token_hash, expires_at, recovery_channel, destination_hash, token_version_snapshot)
       VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), ?, ?, ?)`,
      [
        userId,
        tokenHash,
        ttlMinutes,
        channel,
        hashDestination(channel, destination),
        version,
      ],
    );
    await connection.execute(
      `INSERT INTO auth_password_reset_tokens (user_id, token_hash, expires_at)
       VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE))`,
      [userId, otpHash, otpTtlMinutes],
    );
    const [rows] = await connection.execute(
      "SELECT expires_at FROM auth_password_reset_tokens WHERE id = ? LIMIT 1",
      [result.insertId],
    );
    await connection.commit();
    return rows[0]?.expires_at;
  } catch (error) {
    await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

// The initial token lookup only locates the user. Both the account and token
// must be read under locks before checking their current state.
async function lockVerifiedReset(
  connection,
  { tokenHash, otpHash, attemptBucketHash },
) {
  const candidate = await findResetTokenCandidate(connection, tokenHash);
  if (!candidate) return null;
  const userId = candidate.user_id;
  const account = await lockRecoveryAccount(connection, userId);
  if (account?.status !== "active") return null;

  const token = await lockActiveResetToken(connection, userId, tokenHash);
  if (!token || token.token_version_snapshot !== account.token_version)
    return null;
  const type = token.recovery_channel;
  const destination = recoveryDestination(account, type);
  if (
    !destination ||
    !secureHashEquals(
      token.destination_hash,
      hashDestination(type, destination),
    )
  )
    return null;

  const previousAttempts = await getResetOtpAttemptCount(
    connection,
    attemptBucketHash,
  );
  if (previousAttempts >= RESET_OTP_MAX_ATTEMPTS) {
    await invalidateUserResetCredentials(connection, userId);
    return null;
  }
  if (await lockActiveResetOtp(connection, userId, token.id, otpHash)) {
    return { userId, type, destination };
  }
  const attempts = await incrementRateLimitCounter(
    attemptBucketHash,
    RESET_OTP_ATTEMPT_WINDOW_START,
    token.expires_at,
    connection,
  );
  if (attempts >= RESET_OTP_MAX_ATTEMPTS)
    await invalidateUserResetCredentials(connection, userId);
  return null;
}

async function runPasswordResetTransaction(credentials, passwordHash) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const recovery = await lockVerifiedReset(connection, credentials);
    if (
      recovery &&
      passwordHash !== undefined &&
      !(await updatePasswordHash(connection, recovery.userId, passwordHash))
    ) {
      throw new Error("Password update did not affect one user");
    }
    await connection.commit();
    return recovery;
  } catch (error) {
    await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

async function checkPasswordResetCredentials(credentials) {
  return Boolean(await runPasswordResetTransaction(credentials));
}

async function consumePasswordReset({ passwordHash, ...credentials }) {
  return runPasswordResetTransaction(credentials, passwordHash);
}

async function invalidatePasswordReset(tokenHash) {
  await pool.execute(
    `UPDATE auth_password_reset_tokens SET used_at = UTC_TIMESTAMP()
     WHERE token_hash = ? AND used_at IS NULL`,
    [tokenHash],
  );
}

const authModel = {
  getLoginOtpStore: () =>
    createLoginOtpStore({ db: pool, secret: getAuthConfig().secret }),
  getConnection,
  findPasswordHashForUpdate,
  updatePasswordHash,
  findUserByIdentifier,
  findLoginAccountById,
  markLoginMobileVerified: (account) => persistLoginMobileVerification(pool, account),
  checkRegistrationDuplicate,
  registerCustomer,
  findActiveUserById,
  isUserActive,
  isAdmin,
  getAdminAccess,
  incrementRateLimitCounter,
  createPasswordReset,
  checkPasswordResetCredentials,
  consumePasswordReset,
  invalidatePasswordReset,
  invalidateUserResetCredentials,
};

export {
  getConnection,
  findPasswordHashForUpdate,
  updatePasswordHash,
  findUserByIdentifier,
  findLoginAccountById,
  registerCustomer,
  findActiveUserById,
  isUserActive,
  isAdmin,
  incrementRateLimitCounter,
  createPasswordReset,
  checkPasswordResetCredentials,
  consumePasswordReset,
  invalidatePasswordReset,
  invalidateUserResetCredentials,
};

export default authModel;
