import { getClientIp } from "../utils/clientIp.js";
import crypto from "node:crypto";
import authModel from "../modules/auth/auth.model.js";
import { getAuthConfig } from "../config/auth.js";
import {
  normalizeIdentifier,
  normalizeRecoveryIdentifier,
  isValidLoginToken,
  isValidRegistrationToken,
} from "../modules/auth/auth.validator.js";
import { isValidMobile, normalizeMobile } from "../utils/validationHelper.js";
import ApiError from "../utils/ApiError.js";

function sqlDate(date) {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

function createRateLimiter({
  incrementCounter = authModel.incrementRateLimitCounter,
} = {}) {
  return (scope) => async (req, res, next) => {
    try {
      const config = getAuthConfig();
      const policy = config.rateLimits[scope];
      if (!policy) throw new Error("Unknown authentication rate-limit scope");
      const now = Date.now();
      const windowMs = policy.windowSeconds * 1000;
      const windowStartMs = Math.floor(now / windowMs) * windowMs;
      const windowStart = sqlDate(new Date(windowStartMs));
      const expiresAt = sqlDate(new Date(windowStartMs + windowMs * 2));
      const buckets = [
        {
          kind: "ip",
          value: getClientIp(req) || "unknown",
          maximum: policy.ip,
        },
      ];

      if (
        (scope === "changePassword" || scope === "adminAccountOtp") &&
        req.user?.id
      ) {
        buckets.push({
          kind: "user",
          value: req.user.id,
          maximum: policy.identifier,
        });
      } else if (scope === "loginOtp" || scope === "loginOtpResend") {
        const token = req.body?.loginToken;
        if (isValidLoginToken(token)) {
          buckets.push({
            kind: "token",
            value: token,
            maximum: policy.identifier,
          });
        }
      } else if (scope === "registrationOtp" || scope === "registrationOtpResend") {
        const token = req.body?.registrationToken;
        if (isValidRegistrationToken(token)) {
          buckets.push({ kind: "token", value: token, maximum: policy.identifier });
        }
      } else if (scope === "resetPassword") {
        const token = req.body?.token;
        if (typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token)) {
          buckets.push({
            kind: "token",
            value: token,
            maximum: policy.identifier,
          });
        }
      } else {
        const normalized =
          scope === "forgotPassword"
            ? normalizeRecoveryIdentifier(req.body?.identifier)
            : normalizeIdentifier(req.body?.identifier ?? req.body?.email);
        if (normalized) {
          const value =
            normalized.type === "mobile"
              ? normalizeMobile(normalized.identifier)
              : normalized.identifier;
          buckets.push({
            kind: "identifier",
            value,
            maximum: policy.identifier,
          });
        }
      }

      if (scope === "register" && typeof req.body?.mobile === "string" && isValidMobile(req.body.mobile)) {
        buckets.push({ kind: "mobile", value: normalizeMobile(req.body.mobile), maximum: policy.identifier });
      }

      const key = crypto
        .createHmac("sha256", config.secret)
        .update("aquapay-auth-rate-limits")
        .digest();
      const counts = await Promise.all(
        buckets.map(({ kind, value }) => {
          const hash = crypto
            .createHmac("sha256", key)
            .update(`${scope}:${kind}:${value}`)
            .digest("hex");
          return incrementCounter(hash, windowStart, expiresAt);
        }),
      );
      const exceeded = counts.findIndex(
        (count, index) => count > buckets[index].maximum,
      );
      if (exceeded !== -1) {
        const retryAfter = Math.max(
          1,
          Math.ceil((windowStartMs + windowMs - now) / 1000),
        );
        res.set("Retry-After", String(retryAfter));
        return next(
          new ApiError(
            429,
            "Too many authentication attempts. Try again later.",
            "RATE_LIMITED",
          ),
        );
      }
      return next();
    } catch {
      console.error("Authentication rate-limit storage unavailable");
      return next(
        new ApiError(
          503,
          "Authentication is temporarily unavailable",
          "SERVICE_UNAVAILABLE",
        ),
      );
    }
  };
}

const rateLimit = createRateLimiter();

export { rateLimit, createRateLimiter };
export default { rateLimit, createRateLimiter };
