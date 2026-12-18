import crypto from "node:crypto";
import redisConnection from "../../config/redis.js";
import { getAppConfig, getRedisConfig } from "../../config/env.js";
import ApiError from "../../utils/ApiError.js";

const TTL = 3600;
const IDLE_SECONDS = 300;
const secretPattern = /^[A-Za-z0-9_-]{43}$/;

export function allowedBrowserOrigin(origin) {
  if (!origin) return false;
  const configured = (process.env.CORS_ORIGINS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (configured.length) return configured.includes(origin);
  return (
    getAppConfig().environment === "development" &&
    ["http://localhost:5173", "http://127.0.0.1:5173"].includes(origin)
  );
}

export function requireBrowserRequest(req) {
  if (
    req.get("X-PayTeam-Browser") !== "1" ||
    !allowedBrowserOrigin(req.get("Origin")) ||
    req.get("Sec-Fetch-Site") === "cross-site"
  ) {
    throw new ApiError(
      403,
      "Browser request origin could not be verified",
      [],
      "CSRF_REJECTED",
    );
  }
}

export function isBrowserRequest(req) {
  return Boolean(
    req.get("Origin") ||
    req.get("Sec-Fetch-Site") ||
    req.get("X-PayTeam-Browser") ||
    readSecret(req),
  );
}

function cookie() {
  const secure =
    getAppConfig().environment === "production" ||
    process.env.BROWSER_SESSION_SECURE === "true";
  return {
    name: secure ? "__Host-payteam_session" : "payteam_session",
    options: {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: secure ? "/" : "/api",
    },
  };
}

function readSecret(req) {
  const prefix = `${cookie().name}=`;
  const matches = (req.get("Cookie") || "")
    .split(";")
    .map((value) => value.trim())
    .filter((value) => value.startsWith(prefix));
  const secret = matches.length === 1 && matches[0].slice(prefix.length);
  return secretPattern.test(secret || "") ? secret : null;
}

function key(secret) {
  return `${getRedisConfig().keyPrefix}:browser-session:${crypto.createHash("sha256").update(secret).digest("hex")}`;
}

function activeSessionKey(subject) {
  return `${getRedisConfig().keyPrefix}:active-browser-session:${subject}`;
}

function sessionReplaced() {
  return new ApiError(
    401,
    "You were signed out because your account was signed in on another device.",
    [],
    "SESSION_REPLACED",
  );
}

async function withRedis(operation) {
  try {
    return await operation(await redisConnection.getRedisClient());
  } catch (error) {
    if (
      error instanceof ApiError &&
      ["SESSION_CHANGED", "SESSION_REPLACED"].includes(error.code)
    ) {
      throw error;
    }
    throw new ApiError(
      503,
      "Browser session storage is temporarily unavailable",
      [],
      "SERVICE_UNAVAILABLE",
    );
  }
}

function parseRecord(raw) {
  if (!raw) return null;
  const session = JSON.parse(raw);
  return typeof session.subject === "string" &&
    /^[1-9]\d*$/.test(session.subject) &&
    Number.isInteger(session.version) &&
    session.version >= 0 &&
    session.version <= 0xffffffff &&
    typeof session.tag === "string" &&
    secretPattern.test(session.tag) &&
    Number.isSafeInteger(session.idleExpiresAt) &&
    session.idleExpiresAt > Date.now() &&
    Number.isSafeInteger(session.expiresAt) &&
    session.expiresAt > Date.now()
    ? session
    : null;
}

function checkTag(req, session, required) {
  const tag = req.get("X-PayTeam-Session");
  if ((required || tag !== undefined) && tag !== session.tag) {
    throw new ApiError(
      409,
      "Browser session changed. Reload and try again.",
      [],
      "SESSION_CHANGED",
    );
  }
}

export async function resolveBrowserSession(req) {
  const secret = readSecret(req);
  if (!secret) return null;
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  if (unsafe) requireBrowserRequest(req);
  const sessionKey = key(secret);
  const session = await withRedis(async (client) => {
    const initial = parseRecord(await client.get(sessionKey));
    if (!initial) return null;

    // Read the session and account pointer together after discovering its owner.
    const [raw, active] = await client.mGet([
      sessionKey,
      activeSessionKey(initial.subject),
    ]);
    const current = parseRecord(raw);
    if (!current || current.subject !== initial.subject || !active) return null;
    if (active !== sessionKey) throw sessionReplaced();
    return current;
  });
  if (session) checkTag(req, session, unsafe);
  return session;
}

const replaceBrowserSession = `
  if not redis.call("SET", KEYS[1], ARGV[1], "PX", ARGV[2], "NX") then return 0 end
  redis.call("SET", KEYS[2], KEYS[1], "PX", ARGV[2])
  if KEYS[3] and KEYS[3] ~= KEYS[1] then redis.call("DEL", KEYS[3]) end
  return 1
`;
//redis 
export async function startBrowserSession(req, res, credentials) {
  const secret = crypto.randomBytes(32).toString("base64url");
  const previous = readSecret(req);
  const now = Date.now();
  const session = {
    ...credentials,
    tag: crypto.randomBytes(32).toString("base64url"),
    expiresAt: now + TTL * 1000,
    idleExpiresAt: now + IDLE_SECONDS * 1000,
  };
  await withRedis(async (client) => {
    const keys = [key(secret), activeSessionKey(session.subject)];
    if (previous) keys.push(key(previous));
    const created = await client.eval(replaceBrowserSession, {
      keys,
      arguments: [JSON.stringify(session), String(IDLE_SECONDS * 1000)],
    });
    if (!created) {
      throw new Error("Session key collision");
    }
  });
  const { name, options } = cookie();
  res.cookie(name, secret, { ...options, maxAge: TTL * 1000 });
}

// Recheck inside Redis so delayed activity cannot renew a replaced or logged-out
// session or shorten a newer deadline set by another tab.
const renewIdleSession = `
  local raw = redis.call("GET", KEYS[1])
  if not raw then return 0 end
  local session = cjson.decode(raw)
  local now = tonumber(ARGV[1])
  if session.tag ~= ARGV[2] or not session.idleExpiresAt
      or session.idleExpiresAt <= now or session.expiresAt <= now then
    return 0
  end

  local active = redis.call("GET", KEYS[2])
  if not active then return 0 end
  if active ~= KEYS[1] then return -1 end

  local deadline = math.min(session.expiresAt, now + tonumber(ARGV[3]))
  if deadline > session.idleExpiresAt then
    session.idleExpiresAt = deadline
    redis.call("SET", KEYS[1], cjson.encode(session), "PX", deadline - now)
    redis.call("PEXPIRE", KEYS[2], deadline - now)
  end
  return session.idleExpiresAt
`;

export async function refreshBrowserActivity(req) {
  // requireAuth has already checked the origin, cookie, tag and account.
  const secret = readSecret(req);
  if (!req.browserSession || !req.user?.id || !secret) {
    throw new ApiError(401, "Browser session required", [], "UNAUTHORIZED");
  }

  const ageMs = req.body?.ageMs;
  const idleMs = IDLE_SECONDS * 1000;
  if (!Number.isSafeInteger(ageMs) || ageMs < 0 || ageMs >= idleMs) {
    throw new ApiError(400, "Invalid activity age", [], "VALIDATION_ERROR");
  }

  const deadline = await withRedis((client) =>
    client.eval(renewIdleSession, {
      keys: [key(secret), activeSessionKey(req.user.id)],
      arguments: [
        String(Date.now()),
        req.browserSession.tag,
        String(idleMs - ageMs),
      ],
    }),
  );
  if (deadline === -1) throw sessionReplaced();
  if (!deadline) throw new ApiError(401, "Session expired", [], "UNAUTHORIZED");
  return deadline;
}

const removeBrowserSession = `
  if redis.call("GET", KEYS[2]) == KEYS[1] then redis.call("DEL", KEYS[2]) end
  return redis.call("DEL", KEYS[1])
`;

export async function endBrowserSession(req, res) {
  requireBrowserRequest(req);
  const secret = readSecret(req);
  if (secret) {
    await withRedis(async (client) => {
      const sessionKey = key(secret);
      const session = parseRecord(await client.get(sessionKey));
      if (!session) return client.del(sessionKey);
      checkTag(req, session, true);
      return client.eval(removeBrowserSession, {
        keys: [sessionKey, activeSessionKey(session.subject)],
        arguments: [],
      });
    });
  }
  const { name, options } = cookie();
  res.clearCookie(name, options);
}
