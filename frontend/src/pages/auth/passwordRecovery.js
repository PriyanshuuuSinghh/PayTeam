// The opaque challenge is returned for both real and ineligible accounts.
export const isResetToken = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

export function readRecoveryResponse(response) {
  if (response?.success !== true) throw new Error("Recovery was not confirmed");
  const token = response.data?.resetToken;
  if (!isResetToken(token)) throw new Error("Recovery challenge was not returned. Try again later.");
  return { step: "otp", token };
}

export const RECOVERY_OTP_SECONDS = 300;

export function confirmRecoveryOtp(response) {
  if (response?.success !== true) throw new Error("OTP verification was not confirmed");
  return "reset";
}

export function validateRecoveryPassword({ token, otp, password, confirmation }) {
  if (!isResetToken(token)) return "Request a new verification code.";
  if (!/^\d{6}$/.test(otp)) return "Enter the six-digit verification code.";
  if (password.length < 8) return "Use at least 8 characters for your password.";
  if (new TextEncoder().encode(password).length > 72)
    return "Password must not exceed 72 bytes.";
  if (password !== confirmation) return "Passwords do not match.";
  return null;
}

export function confirmPasswordReset(response) {
  if (response?.success !== true) throw new Error("Password reset was not confirmed");
}
