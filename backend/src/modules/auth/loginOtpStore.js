import crypto from "node:crypto";
import { normalizeMobile } from "../../utils/validationHelper.js";
import { LOGIN_TOKEN_PATTERN } from "./loginOtpToken.js";

const TTL_SECONDS = 300;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 30;
const MAX_RESENDS = 3;

function equalHash(left, right) {
  return (
    typeof left === "string" &&
    /^[a-f0-9]{64}$/.test(left) &&
    crypto.timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"))
  );
}

function createLoginOtpStore({ db, secret, randomInt = crypto.randomInt }) {
  function hmac(purpose, value) {
    return crypto
      .createHmac("sha256", secret)
      .update(`payteam:login:${purpose}:${value}`)
      .digest("hex");
  }
  function parseToken(loginToken) {
    const match =
      typeof loginToken === "string" && LOGIN_TOKEN_PATTERN.exec(loginToken);
    return match
      ? { userId: match[1], tokenHash: hmac("token", loginToken) }
      : null;
  }
  function hashOtp(loginToken, otp) {
    return hmac("otp", `${loginToken}:${otp}`);
  }
  function generateOtp() {
    return String(randomInt(0, 1_000_000)).padStart(6, "0");
  }
  // Keep the existing hash for console/legacy challenges. SMS delivery has a
  // separately keyed binding, so a console or pre-upgrade OTP can authenticate
  // as before but can never establish mobile ownership for recovery.
  function destinationHash(user, deliveryMode) {
    return hmac(deliveryMode === "sms" ? "destination-sms" : "destination",
      normalizeMobile(user.mobile));
  }
  function matchesSmsAccount(user, challenge) {
    return user.token_version === challenge.token_version_snapshot &&
      equalHash(challenge.destination_hash, destinationHash(user, "sms"));
  }
  function matchesAccount(user, challenge) {
    return matchesSmsAccount(user, challenge) ||
      (user.token_version === challenge.token_version_snapshot &&
        equalHash(challenge.destination_hash, destinationHash(user)));
  }

  async function withChallenge(parsed, operation) {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [[row]] = await connection.execute(
        `SELECT id, otp_hash, token_version_snapshot, destination_hash, attempts, max_attempts,
                resend_count, delivered_at,
                CEILING(TIMESTAMPDIFF(MICROSECOND, UTC_TIMESTAMP(3), expires_at) / 1000000) AS ttl,
                TIMESTAMPDIFF(SECOND, delivery_attempted_at, UTC_TIMESTAMP(3)) AS seconds_since_send
           FROM auth_otp_challenges
          WHERE login_token_hash = ? AND user_id = ? AND purpose = 'login'
            AND consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > UTC_TIMESTAMP(3)
          FOR UPDATE`,
        [parsed.tokenHash, parsed.userId],
      );
      const result = row ? await operation(connection, row) : null;
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback().catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  }

  async function issue(user, { deliveryMode } = {}) {
    const loginToken = `${user.id}.${crypto.randomBytes(32).toString("base64url")}`;
    const { tokenHash } = parseToken(loginToken);
    const otp = generateOtp();
    await db.execute(
      `INSERT INTO auth_otp_challenges
         (purpose, user_id, login_token_hash, channel, destination_hash, otp_hash, token_version_snapshot,
          max_attempts, flow_expires_at, expires_at, delivery_attempted_at)
       VALUES ('login', ?, ?, 'mobile', ?, ?, ?, ?,
               TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)), TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)), UTC_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE
         login_token_hash = VALUES(login_token_hash), destination_hash = VALUES(destination_hash),
         otp_hash = VALUES(otp_hash), token_version_snapshot = VALUES(token_version_snapshot),
         attempts = 0, max_attempts = VALUES(max_attempts), resend_count = 0,
         flow_expires_at = VALUES(flow_expires_at), expires_at = VALUES(expires_at),
         delivery_attempted_at = VALUES(delivery_attempted_at), delivered_at = NULL,
         consumed_at = NULL, invalidated_at = NULL`,
      [
        user.id,
        tokenHash,
        destinationHash(user, deliveryMode),
        hashOtp(loginToken, otp),
        user.token_version,
        MAX_ATTEMPTS,
        TTL_SECONDS,
        TTL_SECONDS,
      ],
    );
    return { loginToken, otp, expiresIn: TTL_SECONDS };
  }

  async function confirmDelivery({ loginToken, otp }) {
    const { tokenHash } = parseToken(loginToken);
    const [result] = await db.execute(
      `UPDATE auth_otp_challenges SET delivered_at = UTC_TIMESTAMP(3)
        WHERE login_token_hash = ? AND purpose = 'login' AND otp_hash = ?
          AND consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > UTC_TIMESTAMP(3)`,
      [tokenHash, hashOtp(loginToken, otp)],
    );
    return result.affectedRows === 1;
  }

  async function verify(loginToken, otp) {
    const parsed = parseToken(loginToken);
    if (!parsed) return null;
    return withChallenge(parsed, async (connection, row) => {
      if (!row.delivered_at || row.attempts >= row.max_attempts) return null;
      if (!equalHash(row.otp_hash, hashOtp(loginToken, otp))) {
        await connection.execute(
          "UPDATE auth_otp_challenges SET attempts = attempts + 1 WHERE id = ?",
          [row.id],
        );
        return null;
      }
      const [result] = await connection.execute(
        "UPDATE auth_otp_challenges SET consumed_at = UTC_TIMESTAMP(3) WHERE id = ? AND expires_at > UTC_TIMESTAMP(3)",
        [row.id],
      );
      return result.affectedRows === 1
        ? {
            userId: parsed.userId,
            token_version_snapshot: row.token_version_snapshot,
            destination_hash: row.destination_hash,
          }
        : null;
    });
  }

  async function resend(loginToken, user, { deliveryMode } = {}) {
    const parsed = parseToken(loginToken);
    if (!parsed || parsed.userId !== String(user.id)) return null;
    return withChallenge(parsed, async (connection, row) => {
      if (!matchesAccount(user, row) || row.attempts >= row.max_attempts)
        return null;
      if (
        row.seconds_since_send < RESEND_COOLDOWN_SECONDS ||
        row.resend_count >= MAX_RESENDS
      )
        return { rateLimited: true };
      let otp;
      do {
        otp = generateOtp();
      } while (equalHash(row.otp_hash, hashOtp(loginToken, otp)));
      await connection.execute(
        `UPDATE auth_otp_challenges
            SET otp_hash = ?, destination_hash = ?, resend_count = resend_count + 1,
                delivery_attempted_at = UTC_TIMESTAMP(3), delivered_at = NULL
          WHERE id = ?`,
        [hashOtp(loginToken, otp), destinationHash(user, deliveryMode), row.id],
      );
      return { loginToken, otp, expiresIn: Number(row.ttl) };
    });
  }

  return { issue, confirmDelivery, verify, resend, parseToken, matchesAccount, matchesSmsAccount };
}

export {
  createLoginOtpStore,
  TTL_SECONDS,
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_SECONDS,
};
