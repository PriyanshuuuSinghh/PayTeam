import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { getKycStorageProvider, getR2Config } from "./r2.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, "../..");

// Tests supply their own configuration and must never inherit backend/.env.
// Normal development and production startup retain the existing dotenv behavior.
if (process.env.APP_ENV !== "test" && process.env.NODE_ENV !== "test") {
  dotenv.config({ path: path.join(backendRoot, ".env") });
}

const VALID_APP_ENVS = new Set(["development", "test", "production"]);
const DIGILOCKER_CALLBACK_PATH = "/api/kyc/digilocker/callback";

function requiredString(env, name) {
  const value = env[name];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} is required`);
  }
  return value.trim();
}

function positiveInteger(env, name, fallback, min, max = 10000) {
  const raw = env[name] === undefined || env[name] === "" ? String(fallback) : String(env[name]);
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a positive integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

function getRuntimeEnvironment(env = process.env) {
  const app = env.APP_ENV?.trim();
  const node = env.NODE_ENV?.trim();
  if ([app, node].some((value) => value && !VALID_APP_ENVS.has(value))) {
    throw new Error("APP_ENV and NODE_ENV must be development, test, or production when set");
  }
  if (app && node && app !== node) {
    throw new Error("APP_ENV and NODE_ENV must match when both are set");
  }
  return app || node || "development";
}

function isDevelopmentEnvironment(env = process.env) {
  if (!env.APP_ENV?.trim() && !env.NODE_ENV?.trim()) return false;
  try {
    return getRuntimeEnvironment(env) === "development";
  } catch {
    return false;
  }
}

function getAppConfig(env = process.env) {
  return Object.freeze({
    name: env.APP_NAME?.trim() || "PayTeam",
    environment: getRuntimeEnvironment(env),
    port: positiveInteger(env, "APP_PORT", 3000, 1, 65535),
  });
}

function assertPayTeamDatabaseName(databaseName) {
  if (!/^payteam_[A-Za-z0-9_]+$/.test(String(databaseName || ""))) {
    throw new Error("DB_NAME must identify a PayTeam database (payteam_*)");
  }
  return databaseName;
}

function getRedisConfig(env = process.env) {
  const { environment } = getAppConfig(env);
  const host = env.REDIS_HOST?.trim() || (
    environment === "development" ? "127.0.0.1" : requiredString(env, "REDIS_HOST")
  );
  const port = positiveInteger(env, "REDIS_PORT", 6379, 1, 65535);
  const keyPrefix = env.REDIS_KEY_PREFIX?.trim() || (
    environment === "development" ? "payteam:development" : requiredString(env, "REDIS_KEY_PREFIX")
  );
  if (!/^payteam:[A-Za-z0-9:_-]+$/.test(keyPrefix)) {
    throw new Error("REDIS_KEY_PREFIX must start with payteam:");
  }
  const password = env.REDIS_PASSWORD?.trim() || "";
  if (environment === "production" && !password) {
    throw new Error("REDIS_PASSWORD is required in production");
  }
  const respVersion = env.REDIS_RESP_VERSION === undefined || env.REDIS_RESP_VERSION === ""
    ? 2
    : Number(env.REDIS_RESP_VERSION);
  if (![2, 3].includes(respVersion)) throw new Error("REDIS_RESP_VERSION must be 2 or 3");
  return Object.freeze({ host, port, password, keyPrefix, respVersion });
}

function getPublicBackendUrl(env = process.env) {
  const value = env.PUBLIC_BACKEND_URL?.trim();
  if (!value) throw new Error("PUBLIC_BACKEND_URL is required for the IDTO callback");

  let url;
  try { url = new URL(value); } catch { throw new Error("PUBLIC_BACKEND_URL must be a valid HTTPS origin"); }
  if (
    url.protocol !== "https:" || url.username || url.password ||
    url.pathname !== "/" || url.search || url.hash
  ) {
    throw new Error("PUBLIC_BACKEND_URL must be an HTTPS origin without a path, credentials, query, or fragment");
  }
  return url.origin;
}

function getDigilockerCallbackUrl(env = process.env) {
  return new URL(DIGILOCKER_CALLBACK_PATH, getPublicBackendUrl(env)).toString();
}

function getOtpConfig(env = process.env) {
  const secret = requiredString(env, "KYC_OTP_SECRET");
  if (secret.length < 32 || /replace|example|placeholder/i.test(secret)) {
    throw new Error("KYC_OTP_SECRET must be a unique value of at least 32 characters");
  }
  return Object.freeze({
    secret,
    expirySeconds: positiveInteger(env, "OTP_EXPIRY", 300, 60, 900),
    maxAttempts: positiveInteger(env, "OTP_MAX_ATTEMPTS", 5, 1, 10),
  });
}

function validateProductionIntegrations(env = process.env) {
  if (getAppConfig(env).environment !== "production") return true;

  const allowedOrigins = (env.CORS_ORIGINS || "").split(",").map((origin) => origin.trim()).filter(Boolean);
  if (allowedOrigins.length === 0 || allowedOrigins.some((origin) => !origin.startsWith("https://"))) {
    throw new Error("CORS_ORIGINS must contain the HTTPS PayTeam frontend origins in production");
  }

  for (const name of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) {
    requiredString(env, name);
  }

  // Keep legacy Cloudinary credentials during the migration for existing evidence.
  if (getKycStorageProvider(env) === "r2") getR2Config(env);

  if ((env.IDTO_PROVIDER_MODE?.trim() || "idto") === "idto") {
    for (const name of ["IDTO_BASE_URL", "IDTO_CLIENT_ID", "IDTO_API_KEY"]) {
      requiredString(env, name);
    }
    const baseUrl = new URL(env.IDTO_BASE_URL);
    getDigilockerCallbackUrl(env);
    if (baseUrl.protocol !== "https:" || baseUrl.hostname !== "prod.idto.ai") {
      throw new Error("Production IDTO and callback URLs must use the approved HTTPS endpoints");
    }
  }

  return true;
}

export {
  assertPayTeamDatabaseName,
  backendRoot,
  getAppConfig,
  getDigilockerCallbackUrl,
  getOtpConfig,
  getPublicBackendUrl,
  getRedisConfig,
  getRuntimeEnvironment,
  isDevelopmentEnvironment,
  positiveInteger,
  requiredString,
  validateProductionIntegrations,
};
