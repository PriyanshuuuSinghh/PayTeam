import { getClientIp } from "../../../utils/clientIp.js";
import authModel from "../../auth/auth.model.js";
import { normalizeIdentifier } from "../../auth/auth.validator.js";
import registrationOtpStore from "../../auth/registrationOtpStore.js";
import { isValidMobile, normalizeMobile } from "../../../utils/validationHelper.js";
import { adminAction, approximateLocation, authenticationEvent, deviceDetails } from "./securityLogs.utils.js";
import { findAttemptAccount, writeAdminLog, writeLoginLog } from "./securityLogs.model.js";
import { lookupCity, resolveLocationNames } from "./reverseGeocode.js";
import { auditMonitor } from "./securityLogs.reliability.js";

const authenticationPaths = new Set([
  "/login", "/login/verify-otp", "/login/resend-otp",
  "/register", "/register/verify-otp", "/register/resend-otp",
]);
const validId = value => /^[1-9]\d{0,19}$/.test(String(value ?? "")) && BigInt(String(value)) <= 18446744073709551615n;
const validRegistrationToken = token => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

function submittedMobile(value) {
  return typeof value === "string" && isValidMobile(value) ? normalizeMobile(value) : null;
}

function attemptedIdentifier(body) {
  const normalized = normalizeIdentifier(body.identifier ?? body.email);
  if (!normalized) return null;
  if (normalized.type === "mobile") {
    const mobile = submittedMobile(normalized.identifier);
    return mobile ? { type: "mobile", identifier: mobile } : null;
  }
  return normalized;
}

// JSON outcome records are attempted before sending the response. A bounded
// deadline keeps an audit outage from denying sign-in. Mandatory committed
// admin records are separate and are written by the database transaction.
export function createSecurityAudit({
  enabled = () => process.env.APP_ENV !== "test" && process.env.NODE_ENV !== "test",
  accountLookup = findAttemptAccount,
  loginWriter = writeLoginLog,
  adminWriter = writeAdminLog,
  adminLookup = id => authModel.isAdmin(id),
  registrationMobile = token => registrationOtpStore.readAuditMobile(token),
  geocode = resolveLocationNames,
  parseLoginToken = token => authModel.getLoginOtpStore().parseToken(token),
  monitor = auditMonitor,
  reportFailure = () => monitor.metadataUnavailable(),
} = {}) {
  return (req, res, next) => {
    let path = req.path;
    try { path = decodeURIComponent(path); } catch { /* Retain invalid encoding. */ }
    path = path.replace(/\/+$/, "");
    const lowerPath = path.toLowerCase();
    const authPath = req.method === "POST" && lowerPath.startsWith("/api/auth/") ? lowerPath.slice(9) : "";
    const authentication = authenticationPaths.has(authPath);
    let location = approximateLocation(null);
    if (authentication && req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
      location = approximateLocation(req.body.location);
      delete req.body.location;
    }
    if (!enabled()) return next();
    const action = adminAction(req.method, path);
    if (!authentication && !action) return next();

    const ipAddress = getClientIp(req);
    const device = deviceDetails(req.get("user-agent"));
    const body = req.body || {};
    const identifier = authPath === "/login" ? attemptedIdentifier(body) : null;
    const mobile = authPath === "/register" ? submittedMobile(body.mobile) : null;
    const parseToken = token => {
      try { return parseLoginToken(token); }
      catch { reportFailure(); return null; }
    };
    const attemptedLoginToken = ["/login/verify-otp", "/login/resend-otp"].includes(authPath)
      ? parseToken(body.loginToken) : null;
    const registrationToken = ["/register/verify-otp", "/register/resend-otp"].includes(authPath) && validRegistrationToken(body.registrationToken)
      ? body.registrationToken : null;

    async function recordAuthentication(event, payload) {
      let verifiedUserId = null;
      let loginToken = attemptedLoginToken;
      if (event.status === "success") {
        if (authPath === "/register/verify-otp" && validId(payload.data?.id)) verifiedUserId = String(payload.data.id);
        if (authPath === "/login/verify-otp" && validId(loginToken?.userId)) verifiedUserId = loginToken.userId;
        if (event.stage === "outcome" && !verifiedUserId) {
          throw new Error("Missing confirmed audit subject");
        }
        if (authPath === "/login" && payload.data?.loginToken) loginToken = parseToken(payload.data.loginToken);
      }
      let account = null;
      let registeredMobile = null;
      // Failure to resolve optional metadata must not drop the audit outcome.
      try { account = await accountLookup({ userId: verifiedUserId, identifier, loginToken }); }
      catch { reportFailure(); }
      if (!verifiedUserId && registrationToken) {
        try { registeredMobile = submittedMobile(await registrationMobile(registrationToken)); }
        catch { reportFailure(); }
      }
      let names = lookupCity(location);
      // The optional private provider is only a fallback for final outcomes.
      if (!names && event.stage === "outcome" && location.latitude !== null) {
        try { names = await geocode(location); }
        catch { reportFailure(); }
      }
      await loginWriter({ ...event, ...device, ...location, ...names, ipAddress,
        userId: account?.id ?? verifiedUserId,
        mobile: submittedMobile(account?.mobile) || mobile || registeredMobile ||
          (identifier?.type === "mobile" ? identifier.identifier : null),
      });
      return true;
    }

    const originalJson = res.json;
    let sending = false;
    res.json = function (payload) {
      if (sending) return this;
      const httpStatus = this.statusCode;
      const code = typeof payload?.code === "string" ? payload.code : undefined;
      const event = authentication ? authenticationEvent(authPath, httpStatus, code) : null;
      if (authentication && (!event || (event.status === "success" && payload?.success !== true))) {
        this.json = originalJson;
        return originalJson.call(this, payload);
      }
      if (!authentication && (!validId(req.user?.id) ||
          !(httpStatus >= 400 || (httpStatus >= 200 && httpStatus < 300)))) {
        this.json = originalJson;
        return originalJson.call(this, payload);
      }
      sending = true;
      const response = this;
      // Keep Express's synchronous Response return contract. The send itself
      // waits for the record (or its bounded timeout), not a finish callback.
      void monitor.run(async () => {
        if (authentication) return recordAuthentication(event, payload);
        if (!await adminLookup(req.user.id)) return false;
        await adminWriter({ ...action, actorId: String(req.user.id), ipAddress, httpStatus,
          status: httpStatus < 300 ? "success" : "failed" });
        return true;
      }).then(() => {
        response.json = originalJson;
        if (!response.headersSent && !response.destroyed) {
          response.statusCode = httpStatus;
          originalJson.call(response, payload);
        }
      }).catch(next);
      return response;
    };
    return next();
  };
}

export const securityAudit = createSecurityAudit();
