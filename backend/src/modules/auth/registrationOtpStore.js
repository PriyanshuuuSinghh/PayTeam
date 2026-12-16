import crypto from "node:crypto";
import redisConnection from "../../config/redis.js";
import { getRedisConfig } from "../../config/env.js";
import { getAuthConfig } from "../../config/auth.js";

const TTL_SECONDS = 300;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 30;
const MAX_RESENDS = 3;

// Every transition is atomic. The challenge TTL is never extended by resend.
const ISSUE = `
if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
redis.call('HSET', KEYS[1], 'details', ARGV[1], 'otp', ARGV[2],
  'attempts', 0, 'resends', 0, 'delivered', 0, 'sent', redis.call('TIME')[1])
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('SET', KEYS[2], '1', 'EX', ARGV[4])
return 1
`;

const CONFIRM = `
if redis.call('HGET', KEYS[1], 'otp') ~= ARGV[1] then return 0 end
local ttl = redis.call('PTTL', KEYS[1])
if ttl <= 0 then return 0 end
redis.call('HSET', KEYS[1], 'delivered', 1)
return math.ceil(ttl / 1000)
`;

const VERIFY = `
if redis.call('HGET', KEYS[1], 'delivered') ~= '1' then return nil end
local attempts = tonumber(redis.call('HGET', KEYS[1], 'attempts') or '0')
if attempts >= tonumber(ARGV[2]) then return nil end
if redis.call('HGET', KEYS[1], 'otp') ~= ARGV[1] then
  if redis.call('HINCRBY', KEYS[1], 'attempts', 1) >= tonumber(ARGV[2]) then
    redis.call('DEL', KEYS[1])
  end
  return nil
end
local details = redis.call('HGET', KEYS[1], 'details')
redis.call('DEL', KEYS[1])
return details
`;

const RESEND = `
local details = redis.call('HGET', KEYS[1], 'details')
if not details then return {0} end
local now = tonumber(redis.call('TIME')[1])
local last = tonumber(redis.call('HGET', KEYS[1], 'sent'))
if now - last < tonumber(ARGV[2]) or
   tonumber(redis.call('HGET', KEYS[1], 'resends')) >= tonumber(ARGV[3]) then
  return {2}
end
if redis.call('HGET', KEYS[1], 'otp') == ARGV[1] then return {3} end
redis.call('HSET', KEYS[1], 'otp', ARGV[1], 'delivered', 0, 'sent', now)
redis.call('HINCRBY', KEYS[1], 'resends', 1)
return {1, details}
`;

function digest(purpose, value) {
  return crypto.createHmac("sha256", getAuthConfig().secret)
    .update(`payteam:registration:${purpose}:${value}`).digest("hex");
}

function challengeKey(token) {
  return `${getRedisConfig().keyPrefix}:auth:registration:${digest("token", token)}`;
}

function mobileCooldownKey(mobile) {
  return `${getRedisConfig().keyPrefix}:auth:registration:cooldown:${digest("mobile", mobile)}`;
}

function otpDigest(token, otp) {
  return digest("otp", `${token}:${otp}`);
}

function generateOtp() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

async function issue({ name, email, mobile, passwordHash }) {
  const details = { name, email, mobile, passwordHash };
  const client = await redisConnection.getRedisClient();
  const registrationToken = crypto.randomBytes(32).toString("base64url");
  const otp = generateOtp();
  const accepted = await client.eval(ISSUE, {
    keys: [challengeKey(registrationToken), mobileCooldownKey(details.mobile)],
    arguments: [JSON.stringify(details), otpDigest(registrationToken, otp), String(TTL_SECONDS), String(RESEND_COOLDOWN_SECONDS)],
  });
  if (Number(accepted) !== 1) return { rateLimited: true };
  return { registrationToken, otp, mobile: details.mobile };
}

async function confirmDelivery({ registrationToken, otp }) {
  const client = await redisConnection.getRedisClient();
  const ttl = Number(await client.eval(CONFIRM, {
    keys: [challengeKey(registrationToken)],
    arguments: [otpDigest(registrationToken, otp)],
  }));
  return Math.max(0, ttl);
}

async function verify(registrationToken, otp) {
  const client = await redisConnection.getRedisClient();
  const details = await client.eval(VERIFY, {
    keys: [challengeKey(registrationToken)],
    arguments: [otpDigest(registrationToken, otp), String(MAX_ATTEMPTS)],
  });
  return details ? JSON.parse(String(details)) : null;
}

async function resend(registrationToken) {
  const client = await redisConnection.getRedisClient();
  // Retry an extremely unlikely collision without spending the resend budget.
  for (let attempt = 0; attempt < 3; attempt++) {
    const otp = generateOtp();
    const result = await client.eval(RESEND, {
      keys: [challengeKey(registrationToken)],
      arguments: [otpDigest(registrationToken, otp), String(RESEND_COOLDOWN_SECONDS), String(MAX_RESENDS)],
    });
    switch (Number(result[0])) {
      case 0: return null;
      case 2: return { rateLimited: true };
      case 3: continue;
      case 1: return { registrationToken, otp, mobile: JSON.parse(String(result[1])).mobile };
      default: throw new Error("Unexpected registration OTP store response");
    }
  }
  throw new Error("Unable to generate a new registration OTP");
}

// Only audit a still-existing challenge; never return its password hash or OTP.
async function readAuditMobile(registrationToken) {
  if (typeof registrationToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(registrationToken)) return null;
  const client = await redisConnection.getRedisClient();
  const details = await client.hGet(challengeKey(registrationToken), "details");
  return details ? JSON.parse(String(details)).mobile ?? null : null;
}

export default { issue, confirmDelivery, verify, resend, readAuditMobile };
