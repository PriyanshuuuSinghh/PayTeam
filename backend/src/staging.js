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
// Match whole paths. Keep capabilities method-specific so a new sibling
// route or a write on an existing read path requires a separate review.
const uuid = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}";
const id = "[1-9][0-9]{0,19}";
const scheme = "/admin/schemes/" + id;
const service = scheme + "/services/" + uuid;
const version = scheme + "/versions/" + id;
const versionService = version + "/services/(?:" + id + "|" + uuid + ")";
const addMoney = version + "/add-money/[A-Za-z](?:[A-Za-z0-9_-]|%20){0,39}";
const customer = "/admin/schemes/customers/" + id;

function paths(...patterns) {
  return new RegExp("^(?:" + patterns.join("|") + ")/?$");
}

const allowed = new Map([
  ["GET", paths(
    "/health", "/auth/me", "/kyc/status", "/users", "/users/" + id,
    "/admin/(?:account-summary|business-insights|business-performance|platform-health|analytics-summary(?:/unresolved)?)",
    "/admin/dmt-payouts/reconciliation-queue",
    "/admin/payments/silver-pg5/instant-funding",
    "/(?:admin|customer)/reports/(?:all|pg|payout|bbps|offline)",
    "/payments/(?:transactions|dashboard/overview|customer/activity|add-money/overview)",
    "/payments/" + uuid, "/payments/payouts/" + id,
    "/admin/catalogue/operators", "/admin/catalogue/services/" + id + "(?:/operators)?",
    "/admin/schemes", "/admin/schemes/assignment-options",
    customer + "/(?:assignment-history|resolution)",
    scheme, scheme + "/(?:customers|audit|services|service-options|versions)",
    service, version, version + "/(?:publication-review|services)",
    versionService + "/operators", addMoney,
  )],
  ["POST", paths(
    "/auth/(?:register|login|login/verify-otp|login/resend-otp|activity|logout|forgot-password|reset-password|change-password)",
    "/auth/admin-account/(?:profile|password)/(?:request|resend|verify)",
    "/users/" + id + "/reset-password",
    "/pricing/preview", "/admin/schemes/pricing/preview",
    "/admin/schemes", customer + "/add-money-calculation",
    scheme + "/(?:activate|deactivate|services|versions)",
    service + "/(?:operators|draft)", version + "/(?:clone|publish)",
  )],
  ["PATCH", paths("/users/" + id + "(?:/status)?", scheme)],
  ["PUT", paths(
    "/admin/schemes/customers/assignments", customer + "/assignment",
    scheme + "/default", service + "/(?:availability|pricing-draft)",
    versionService, versionService + "/operators/" + id + "/pricing", addMoney,
  )],
]);

export function stagingAccess(req, res, next) {
  const method = req.method === "HEAD" ? "GET" : req.method;
  if (allowed.get(method)?.test(req.path)) return next();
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
