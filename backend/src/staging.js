import { getRuntimeEnvironment } from "./config/env.js";

// This is an opt-in restriction on a production runtime, never a fourth
// APP_ENV. Reject conflicting settings instead of silently changing them.
const incompatibleFlags = [
  "PAYTEAM_LIVE_KYC_ENABLED",
  "IDTO_SKIP_XML_SIGNATURE_VERIFICATION",
  "PAYTEAM_PAYIN_ROUTES_ENABLED",
  "PAYTEAM_SILVER_PG5_ROUTES_ENABLED",
  "PAYTEAM_PG1_CALLBACK_PRICING",
  "NIXASOFT_SILVER_PG_1_ENABLED",
  "NIXASOFT_SILVER_PG_2_ENABLED",
  "NIXASOFT_SILVER_PG_3_ENABLED",
  "NIXASOFT_SILVER_PG_5_ENABLED",
  "NIXASOFT_PREMIUM_PG3_ENABLED",
  "NIXASOFT_DMT_VERIFICATION_ENABLED",
  "NIXASOFT_DMT_PAYOUT_ENABLED",
  "DMT_DEV_UNFUNDED_PAYOUT_ENABLED",
  "DMT_DEV_VERIFICATION_FEE_WAIVER",
];

export function stagingEnabled(env) {
  const value = env.PAYTEAM_STAGING_MODE;
  if (value === undefined || value === "false") return false;
  if (value !== "true") throw new Error("PAYTEAM_STAGING_MODE must be true or false");
  if (getRuntimeEnvironment(env) !== "production" ||
      env.APP_ENV !== "production" || env.NODE_ENV !== "production") {
    throw new Error("Staging requires APP_ENV=production and NODE_ENV=production");
  }
  for (const key of incompatibleFlags) {
    if (env[key] && env[key] !== "false") {
      throw new Error("Disable " + key + " before starting staging");
    }
  }
  return true;
}

// Mounted under /api before all routers. Allowed requests still pass through
// their normal authentication, CSRF, OTP and authorization checks.
const reads = [
  /^\/(health|auth\/me|users(?:\/\d+)?)$/,
  /^\/admin\/(account-summary|business-insights|business-performance|platform-health|analytics-summary(?:\/unresolved)?)$/,
  /^\/admin\/(catalogue|schemes)(?:\/[a-zA-Z0-9_-]+)*$/,
];
const sessionPosts = new Set([
  "/auth/login", "/auth/login/verify-otp", "/auth/login/resend-otp",
  "/auth/activity", "/auth/logout",
]);

export function stagingAccess(req, res, next) {
  const path = req.path.replace(/\/$/, "");
  if ((req.method === "GET" || req.method === "HEAD") &&
      reads.some(pattern => pattern.test(path))) return next();
  if (req.method === "POST" && sessionPosts.has(path)) return next();
  return res.status(403).json({
    success: false,
    code: "STAGING_RESTRICTED",
    message: "This operation is unavailable in staging.",
  });
}

export async function checkKycStartup(model, staging) {
  await model.assertSessionSchema();
  if (!staging) return model.assertNoDevelopmentUnverifiedRecords();
  console.warn("Restricted staging active: development KYC records retained. Financial operations and KYC changes blocked.");
}
