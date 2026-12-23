import { isDevelopmentEnvironment } from "../../config/env.js";
import {
  createMobirouteOtpSender,
  createMobirouteLoginSender,
  hasMobiroutePurposeConfig,
} from "./mobirouteLoginSms.js";

function providerConfig(type) {
  if (type !== "email" && type !== "mobile") return null;
  const prefix = type === "email" ? "AUTH_RECOVERY_EMAIL" : "AUTH_RECOVERY_SMS";
  const endpoint = process.env[`${prefix}_URL`];
  const apiKey = process.env[`${prefix}_API_KEY`];
  if (!endpoint || !apiKey) return null;

  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" &&
    !(url.hostname === "localhost" && url.protocol === "http:")
  ) {
    return null;
  }
  return { endpoint: url.toString(), apiKey };
}

function validBaseUrl({ httpsOnly = false } = {}) {
  try {
    const url = new URL(process.env.AUTH_RECOVERY_BASE_URL);
    return (
      !url.username &&
      !url.password &&
      (url.protocol === "https:" ||
        (!httpsOnly &&
          url.protocol === "http:" &&
          url.hostname === "localhost"))
    );
  } catch {
    return false;
  }
}

function hasDedicatedMobileProvider() {
  return hasMobiroutePurposeConfig("recovery") ||
    Boolean(process.env.AUTH_RECOVERY_SMS_URL?.trim() || process.env.AUTH_RECOVERY_SMS_API_KEY?.trim());
}

function isConfigured(type) {
  if (type === "mobile" && hasMobiroutePurposeConfig("recovery")) {
    if (!validBaseUrl({ httpsOnly: true })) return false;
    try {
      createMobirouteOtpSender({ purpose: "recovery" });
      return true;
    } catch {
      return false;
    }
  }
  // Use the approved OTP-only login template if no dedicated recovery
  // transport is configured. Never fall back from a broken dedicated provider.
  if (type === "mobile" && !hasDedicatedMobileProvider()) {
    try {
      createMobirouteLoginSender();
      return true;
    } catch {
      return false;
    }
  }
  if (type) return Boolean(providerConfig(type) && validBaseUrl());
  return isConfigured("email") || isConfigured("mobile");
}

function usesDevelopmentConsole(type) {
  if (!isDevelopmentEnvironment()) return false;
  if (type !== "mobile") return true;
  return (
    !hasDedicatedMobileProvider() &&
    !hasMobiroutePurposeConfig("login") &&
    !["MOBIROUTE_API_URL", "MOBIROUTE_USERNAME", "MOBIROUTE_PASSWORD",
      "MOBIROUTE_API_KEY", "MOBIROUTE_TYPE", "MOBIROUTE_SENDER_ID",
      "MOBIROUTE_ENTITY_ID"].some((key) => process.env[key]?.trim())
  );
}

async function send(type, payload) {
  const config = providerConfig(type);
  if (!config)
    throw new Error(`Password recovery ${type} provider is not configured`);
  const response = await fetch(config.endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    throw new Error(
      `Password recovery ${type} provider returned HTTP ${response.status}`,
    );
  }
}

async function sendPasswordReset({ destination, type, token, otp }) {
  if (usesDevelopmentConsole(type)) {
    console.info(`[PayTeam DEVELOPMENT OTP] ${otp}`);
    return;
  }
  if (!isConfigured(type))
    throw new Error("Password recovery delivery is not configured");

  if (type === "mobile" && !hasDedicatedMobileProvider()) {
    await createMobirouteLoginSender()({ mobile: destination, otp });
    return;
  }

  const resetUrl = new URL(
    "/reset-password",
    process.env.AUTH_RECOVERY_BASE_URL,
  );
  resetUrl.searchParams.set("token", token);
  if (type === "mobile" && hasMobiroutePurposeConfig("recovery")) {
    await createMobirouteOtpSender({ purpose: "recovery" })({
      mobile: destination,
      otp,
      resetUrl: resetUrl.toString(),
    });
    return;
  }
  const message =
    type === "email"
      ? {
          to: destination,
          subject: "Reset your PayTeam password",
          text: `Reset link: ${resetUrl}\nVerification code: ${otp}`,
        }
      : {
          to: destination,
          message: `Reset link: ${resetUrl}\nVerification code: ${otp}`,
        };
  await send(type, message);
}

async function sendSecurityNotice({ type, destination, subject, text }) {
  if (
    !destination ||
    isDevelopmentEnvironment() ||
    !providerConfig(type) ||
    !validBaseUrl()
  )
    return;
  const message =
    type === "email"
      ? { to: destination, subject, text }
      : { to: destination, message: text };
  await send(type, message);
}

function sendPasswordChanged(recovery) {
  return sendSecurityNotice({
    ...recovery,
    subject: "Your PayTeam password was changed",
    text: "Your PayTeam password was changed. If this was not you, contact support.",
  });
}

function sendContactChanged(previous) {
  return sendSecurityNotice({
    ...previous,
    subject: "Your PayTeam contact details were changed",
    text: "A contact on your PayTeam account was changed. If this was not you, contact support.",
  });
}

export {
  isConfigured,
  sendPasswordReset,
  sendPasswordChanged,
  sendContactChanged,
};

export default {
  isConfigured,
  usesDevelopmentConsole,
  sendPasswordReset,
  sendPasswordChanged,
  sendContactChanged,
};
