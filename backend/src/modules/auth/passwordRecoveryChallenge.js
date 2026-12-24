import crypto from "node:crypto";

export const RESET_OTP_TTL_MINUTES = 5;
const RECOVERY_MESSAGE =
  "If the account exists and recovery delivery is available, instructions will be sent.";
const randomToken = () => crypto.randomBytes(32).toString("base64url");

export function hashRecoveryOtp(secret, token, otp) {
  return crypto.createHmac("sha256", secret)
    .update(`payteam:password-reset:otp:${token}:${otp}`)
    .digest("hex");
}

// A browser challenge identifies the transaction; it is not proof of identity.
// A real or independent decoy challenge is returned in the same response shape.
// Only the verified mobile receives the independently generated OTP.
export async function issuePasswordRecovery({ identifier, type = "email" }, {
  config, canDeliver, findAccount, createReset, sendOtp, invalidateReset,
}) {
  const generic = (resetToken = randomToken()) => ({
    message: RECOVERY_MESSAGE,
    resetToken,
  });

  if (!canDeliver()) return generic();
  const account = await findAccount(identifier, type);
  if (account?.status !== "active" || !account.mobile || !account.mobile_verified_at)
    return generic();

  const token = randomToken();
  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const issued = await createReset({
    userId: account.id,
    channel: "mobile",
    destination: account.mobile,
    version: account.token_version,
    tokenHash,
    otpHash: hashRecoveryOtp(config.secret, token, otp),
    ttlMinutes: config.resetTokenTtlMinutes,
    otpTtlMinutes: RESET_OTP_TTL_MINUTES,
  });
  if (!issued) return generic();

  try {
    // Never send the browser challenge to the SMS provider.
    await sendOtp({ destination: account.mobile, type: "mobile", otp });
  } catch {
    // Even if cleanup fails, do not hand out the real credential.
    await invalidateReset(tokenHash).catch(() => {});
    return generic();
  }
  return generic(token);
}
