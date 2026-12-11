import crypto from "node:crypto";
import pool from "../../../config/db.js";
import { getAuthConfig } from "../../../config/auth.js";
import {
  incrementRateLimitCounter,
  invalidateUserResetCredentials,
  updatePasswordHash,
} from "../auth.model.js";

const RESET_OTP_ATTEMPT_WINDOW_START = "2000-01-01 00:00:00";
const RESET_OTP_MAX_ATTEMPTS = 5;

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
    `SELECT id, status, token_version, email, mobile, email_verified_at
       FROM users WHERE id = ? FOR UPDATE`,
    [userId],
  );
  return account;
}

function recoveryDestination(account, channel) {
  if (account?.status !== "active") return null;
  if (channel === "email" && account.email_verified_at) return account.email;
  if (channel === "mobile") return account.mobile;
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

export default {
  createPasswordReset,
  checkPasswordResetCredentials,
  consumePasswordReset,
  invalidatePasswordReset,
};
