import jwt from "jsonwebtoken";
import authModel from "../modules/auth/auth.model.js";
import authService from "../modules/auth/auth.service.js";
import ApiError from "../utils/ApiError.js";
import logKycReadFailure from "../utils/logKycReadFailure.js";
import { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } from "../config/auth.js";
import { resolveBrowserSession } from "../modules/auth/browserSession.js";

function unauthorized(message = "Authentication required") {
  return new ApiError(401, message, [], "UNAUTHORIZED");
}

function forbidden(message = "Admin access required") {
  return new ApiError(403, message, [], "FORBIDDEN");
}

function verifiedBearer(req) {
  const header = req.get("authorization");
  const match =
    typeof header === "string" ? header.match(/^Bearer\s+(\S+)$/i) : null;

  if (!match) throw unauthorized();

  let payload;

  try {
    payload = jwt.verify(match[1], getAuthConfig().secret, {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
  } catch {
    throw unauthorized("Invalid or expired access token");
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.sub !== "string" ||
    !/^[1-9]\d*$/.test(payload.sub) ||
    !Number.isFinite(payload.iat) ||
    !Number.isFinite(payload.exp) ||
    // Pre-S01 tokens are rejected, including for accounts still at version zero.
    !Number.isInteger(payload.ver) ||
    payload.ver < 0 ||
    payload.ver > 0xffffffff
  ) {
    throw unauthorized("Invalid or expired access token");
  }

  return { subject: payload.sub, version: payload.ver };
}

async function resolveCredentials(req) {
  if (req.get("authorization") !== undefined) return verifiedBearer(req);
  const session = await resolveBrowserSession(req);
  if (!session) throw unauthorized();
  req.browserSession = {
    tag: session.tag,
    expiresAt: session.expiresAt,
    idleExpiresAt: session.idleExpiresAt,
  };
  return session;
}

async function authenticate(req, res, next, adminOnly) {
  const started = performance.now();
  let credentials;
  try {
    credentials = await resolveCredentials(req);
  } catch (error) {
    return next(error);
  }

  const { subject, version } = credentials;
  try {
    const access = adminOnly
      ? await authModel.getAdminAccess(subject, version)
      : (await authModel.isUserActive(subject, version))
        ? "active"
        : "inactive";
    if (access === "inactive") {
      return next(unauthorized("Invalid or expired access token"));
    }
    if (adminOnly && access !== "admin") return next(forbidden());
  } catch (error) {
    if (!adminOnly && req.originalUrl?.startsWith("/api/kyc/")) {
      logKycReadFailure("kyc.active_account_lookup", error);
    }
    return next(
      new ApiError(
        503,
        "Authentication is temporarily unavailable",
        [],
        "SERVICE_UNAVAILABLE",
      ),
    );
  }

  req.user = { id: subject };
  req.authVersion = version;
  req.payteamAuthDurationMs = performance.now() - started;
  if (req.browserSession) res.set("Cache-Control", "no-store");
  return next();
}

// Only /auth/me needs the full profile. Its service already queries an active
// account by verified subject and returns the allowlisted projection. Do not
// run an additional active-user query, cache authorization, or trust JWT roles.
async function requireCurrentUser(req, res, next) {
  let subject;
  let profile;
  try {
    const credentials = await resolveCredentials(req);
    subject = credentials.subject;
    profile = await authService.getCurrentUser(subject, credentials.version);
  } catch (error) {
    return next(error);
  }
  req.user = { id: subject };
  req.currentUserProfile = profile;
  return next();
}

function requireAuth(req, res, next) {
  return authenticate(req, res, next, false);
}

// Read-only dashboard routes can verify the active account and its admin role
// together. Other routes keep their existing middleware and authorization.
function requireActiveAdmin(req, res, next) {
  return authenticate(req, res, next, true);
}

async function requireAdmin(req, res, next) {
  if (!req.user?.id) {
    return next(unauthorized());
  }

  try {
    const isAdmin = await authModel.isAdmin(req.user.id);

    if (!isAdmin) {
      return next(forbidden());
    }

    return next();
  } catch {
    return next(
      new ApiError(
        503,
        "Authorization is temporarily unavailable",
        [],
        "SERVICE_UNAVAILABLE",
      ),
    );
  }
}

const authMiddleware = {
  requireAuth,
  requireAdmin,
};

export { requireAuth, requireAdmin, requireActiveAdmin, requireCurrentUser };
export default authMiddleware;
