import {
  isValidMobile,
  normalizeMobile,
} from "../../utils/validationHelper.js";

const OTP_MARKER = "{{OTP}}";
const purposeSettings = {
  login: ["MOBIROUTE_TEMPLATE_ID", "MOBIROUTE_OTP_TEMPLATE"],
  kyc: ["MOBIROUTE_KYC_TEMPLATE_ID", "MOBIROUTE_KYC_OTP_TEMPLATE"],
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
  const params = {
    username: required("MOBIROUTE_USERNAME"),
    password: required("MOBIROUTE_PASSWORD"),
    type: required("MOBIROUTE_TYPE"),
    sender: required("MOBIROUTE_SENDER_ID"),
    entityId: required("MOBIROUTE_ENTITY_ID"),
    templateId: required(templateIdName),
  };

  return async ({ mobile, otp }) => {
    if (!isValidMobile(mobile) || !/^\d{6}$/.test(otp))
      throw new Error("Invalid OTP SMS destination or code");
    const message = template.replace(OTP_MARKER, otp);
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
