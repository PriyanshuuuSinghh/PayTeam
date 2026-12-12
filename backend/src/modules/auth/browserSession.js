import crypto from "node:crypto";
import redisConnection from "../../config/redis.js";
import { getAppConfig, getRedisConfig } from "../../config/env.js";
import ApiError from "../../utils/ApiError.js";

const TTL = 3600;
const secretPattern = /^[A-Za-z0-9_-]{43}$/;

export function allowedBrowserOrigin(origin) {
  if (!origin) return false;
  const configured = (process.env.CORS_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean);
  if (configured.length) return configured.includes(origin);
  return getAppConfig().environment === "development" &&
    ["http://localhost:5173", "http://127.0.0.1:5173"].includes(origin);
}

export function requireBrowserRequest(req) {
  if (req.get("X-PayTeam-Browser") !== "1" ||
      !allowedBrowserOrigin(req.get("Origin")) || req.get("Sec-Fetch-Site") === "cross-site") {
    throw new ApiError(403, "Browser request origin could not be verified", [], "CSRF_REJECTED");
  }
}

export function isBrowserRequest(req) {
  return Boolean(req.get("Origin") || req.get("Sec-Fetch-Site") || req.get("X-PayTeam-Browser") || readSecret(req));
}

function cookie() {
  const secure = getAppConfig().environment === "production" || process.env.BROWSER_SESSION_SECURE === "true";
  return {
    name: secure ? "__Host-payteam_session" : "payteam_session",
    options: { httpOnly: true, secure, sameSite: "lax", path: secure ? "/" : "/api" },
  };
}

function readSecret(req) {
  const prefix = `${cookie().name}=`;
  const matches = (req.get("Cookie") || "").split(";").map(value => value.trim())
    .filter(value => value.startsWith(prefix));
  const secret = matches.length === 1 && matches[0].slice(prefix.length);
  return secretPattern.test(secret || "") ? secret : null;
}

function key(secret) {
  return `${getRedisConfig().keyPrefix}:browser-session:${crypto.createHash("sha256").update(secret).digest("hex")}`;
}

async function withRedis(operation) {
  try {
    return await operation(await redisConnection.getRedisClient());
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 409 && error.code === "SESSION_CHANGED") {
      throw error;
    }
    throw new ApiError(503, "Browser session storage is temporarily unavailable", [], "SERVICE_UNAVAILABLE");
  }
}

function parseRecord(raw) {
  if (!raw) return null;
  const session = JSON.parse(raw);
  return typeof session.subject === "string" && /^[1-9]\d*$/.test(session.subject) &&
    Number.isInteger(session.version) && session.version >= 0 && session.version <= 0xffffffff &&
    typeof session.tag === "string" && secretPattern.test(session.tag) &&
    Number.isSafeInteger(session.expiresAt) && session.expiresAt > Date.now() ? session : null;
}

function checkTag(req, session, required) {
  const tag = req.get("X-PayTeam-Session");
  if ((required || tag !== undefined) && tag !== session.tag) {
    throw new ApiError(409, "Browser session changed. Reload and try again.", [], "SESSION_CHANGED");
  }
}

export async function resolveBrowserSession(req) {
  const secret = readSecret(req);
  if (!secret) return null;
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  if (unsafe) requireBrowserRequest(req);
  const session = await withRedis(async client => parseRecord(await client.get(key(secret))));
  if (session) checkTag(req, session, unsafe);
  return session;
}

export async function startBrowserSession(req, res, credentials) {
  const secret = crypto.randomBytes(32).toString("base64url");
  const previous = readSecret(req);
  const session = {
    ...credentials,
    tag: crypto.randomBytes(32).toString("base64url"),
    expiresAt: Date.now() + TTL * 1000,
  };
  await withRedis(async client => {
    if (await client.set(key(secret), JSON.stringify(session), { EX: TTL, NX: true }) !== "OK") {
      throw new Error("Session key collision");
    }
    if (previous) await client.del(key(previous));
  });
  const { name, options } = cookie();
  res.cookie(name, secret, { ...options, maxAge: TTL * 1000 });
}

export async function endBrowserSession(req, res) {
  requireBrowserRequest(req);
  const secret = readSecret(req);
  if (secret) {
    await withRedis(async client => {
      const sessionKey = key(secret);
      const session = parseRecord(await client.get(sessionKey));
      if (session) checkTag(req, session, true);
      await client.del(sessionKey);
    });
  }
  const { name, options } = cookie();
  res.clearCookie(name, options);
}
