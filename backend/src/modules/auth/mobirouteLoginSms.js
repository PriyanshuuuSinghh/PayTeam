import {
  isValidMobile,
  normalizeMobile,
} from "../../utils/validationHelper.js";

const OTP_MARKER = "{{OTP}}";
const RESET_URL_MARKER = "{{RESET_URL}}";
const purposeSettings = {
  adminProfile: [
    "MOBIROUTE_ADMIN_PROFILE_TEMPLATE_ID",
    "MOBIROUTE_ADMIN_PROFILE_OTP_TEMPLATE",
  ],
  adminPassword: [
    "MOBIROUTE_ADMIN_PASSWORD_TEMPLATE_ID",
    "MOBIROUTE_ADMIN_PASSWORD_OTP_TEMPLATE",
  ],
  login: ["MOBIROUTE_TEMPLATE_ID", "MOBIROUTE_OTP_TEMPLATE"],
  recoveryOtp: ["MOBIROUTE_TEMPLATE_ID", "MOBIROUTE_OTP_TEMPLATE"],
  registration: ["MOBIROUTE_REGISTRATION_TEMPLATE_ID", "MOBIROUTE_REGISTRATION_OTP_TEMPLATE"],
  kyc: ["MOBIROUTE_KYC_TEMPLATE_ID", "MOBIROUTE_KYC_OTP_TEMPLATE"],
  recovery: [
    "MOBIROUTE_RECOVERY_TEMPLATE_ID",
    "MOBIROUTE_RECOVERY_OTP_TEMPLATE",
  ],
};

function hasMobiroutePurposeConfig(purpose, env = process.env) {
  return purposeSettings[purpose].some((name) => env[name]?.trim());
}

function createMobirouteOtpSender({
  purpose,
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  const [templateIdName, templateName] = purposeSettings[purpose];
  const required = (name) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is required for OTP SMS`);
    return value;
  };
  const endpoint = new URL(required("MOBIROUTE_API_URL"));
  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !endpoint.pathname.endsWith("/bulksms.php")
  ) {
    throw new Error(
      "MobiRoute OTP SMS requires the HTTPS bulksms.php endpoint",
    );
  }
  const template = env[templateName];
  if (template?.split(OTP_MARKER).length !== 2) {
    throw new Error(`${templateName} must contain exactly one {{OTP}} marker`);
  }
  if (purpose === "recovery" && template.split(RESET_URL_MARKER).length !== 2) {
    throw new Error(
      `${templateName} must contain exactly one {{RESET_URL}} marker`,
    );
  }
  const params = {
    username: required("MOBIROUTE_USERNAME"),
    password: required("MOBIROUTE_PASSWORD"),
    type: required("MOBIROUTE_TYPE"),
    sender: required("MOBIROUTE_SENDER_ID"),
    entityId: required("MOBIROUTE_ENTITY_ID"),
    templateId: required(templateIdName),
  };

  return async ({ mobile, otp, resetUrl }) => {
    if (!isValidMobile(mobile) || !/^\d{6}$/.test(otp))
      throw new Error("Invalid OTP SMS destination or code");
    let message = template.replace(OTP_MARKER, otp);
    if (purpose === "recovery") {
      let link;
      try {
        link = new URL(resetUrl);
      } catch {
        throw new Error("Invalid recovery SMS reset link");
      }
      if (link.protocol !== "https:" || link.username || link.password)
        throw new Error("Invalid recovery SMS reset link");
      message = message.replace(RESET_URL_MARKER, () => resetUrl);
    }
    const url = new URL(endpoint);
    url.search = new URLSearchParams({
      ...params,
      mobile: normalizeMobile(mobile).slice(1),
      message,
    }).toString();

    try {
      const response = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      const [status, reference] = (await response.text())
        .replace(/<\/?br\s*\/?>/gi, "")
        .split("|")
        .map((value) => value.trim());
      if (response.ok && status.toUpperCase() === "SUCCESS" && reference)
        return;
    } catch {
      // The request URL and provider errors may contain credentials or the OTP.
    }
    throw new Error(
      purpose === "login"
        ? "MobiRoute did not confirm login SMS acceptance"
        : "MobiRoute did not confirm OTP SMS acceptance",
    );
  };
}

function createMobirouteLoginSender(options) {
  return createMobirouteOtpSender({ ...options, purpose: "login" });
}

export {
  createMobirouteLoginSender,
  createMobirouteOtpSender,
  hasMobiroutePurposeConfig,
};
