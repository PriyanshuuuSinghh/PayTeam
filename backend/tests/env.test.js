import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import dotenv from "dotenv";
import { getDigilockerCallbackUrl, getPublicBackendUrl, getOtpConfig, getRedisConfig, validateProductionIntegrations } from "../src/config/env.js";
import { createMobirouteLoginSender } from "../src/modules/auth/mobirouteLoginSms.js";
import { productionEnv } from "../src/modules/kyc/productionKyc.fixture.js";
import {
  assertProductionPayinConfiguration, gatewayCodes, getPayinGateway,
} from "../src/modules/payments/payin/payinGateways.js";

const PRODUCTION_ENV = Object.freeze({
  APP_ENV: "production",
  CORS_ORIGINS: "https://app.example.test",
  CLOUDFLARE_R2_ACCESS_KEY_ID: "synthetic-key",
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: "synthetic-secret",
  CLOUDFLARE_R2_ENDPOINT: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
  CLOUDFLARE_R2_BUCKET_NAME: "payteam-test",
  CLOUDFLARE_R2_KYC_APPROVED: "true",
  IDTO_PROVIDER_MODE: "idto",
  IDTO_BASE_URL: "https://prod.idto.ai",
  IDTO_CLIENT_ID: "synthetic-client",
  IDTO_API_KEY: "synthetic-key",
  PUBLIC_BACKEND_URL: "https://api.example.test",
});

test("DigiLocker callback URL is derived from the public backend origin and keeps the exact path", () => {
  assert.equal(
    getDigilockerCallbackUrl({ PUBLIC_BACKEND_URL: "https://api.example.test" }),
    "https://api.example.test/api/kyc/digilocker/callback",
  );
  assert.equal(
    getDigilockerCallbackUrl({ PUBLIC_BACKEND_URL: "https://api.example.test/" }),
    "https://api.example.test/api/kyc/digilocker/callback",
  );
  assert.equal(getPublicBackendUrl({ PUBLIC_BACKEND_URL: "https://api.example.test:8443" }), "https://api.example.test:8443");
});

test("callback configuration fails closed when the public backend origin is missing or invalid", () => {
  assert.throws(
    () => getDigilockerCallbackUrl({}),
    /PUBLIC_BACKEND_URL is required/,
  );
  for (const value of [
    "",
    "not-a-url",
    "http://api.example.test",
    "https://api.example.test/api",
    "https://api.example.test?source=test",
    "https://api.example.test#fragment",
    "https://user:password@api.example.test",
  ]) {
    assert.throws(() => getDigilockerCallbackUrl({ PUBLIC_BACKEND_URL: value }), /PUBLIC_BACKEND_URL/);
  }
});

test("production IDTO validation requires a valid HTTPS public backend URL", () => {
  assert.equal(validateProductionIntegrations(PRODUCTION_ENV), true);
  assert.throws(
    () => validateProductionIntegrations({ ...PRODUCTION_ENV, PUBLIC_BACKEND_URL: "" }),
    /PUBLIC_BACKEND_URL is required/,
  );
  assert.throws(
    () => validateProductionIntegrations({ ...PRODUCTION_ENV, PUBLIC_BACKEND_URL: "http://api.example.test" }),
    /PUBLIC_BACKEND_URL must be an HTTPS origin/,
  );
});

test("production rejects a configured public R2 URL", () => {
  assert.throws(() => validateProductionIntegrations({
    ...PRODUCTION_ENV, CLOUDFLARE_R2_PUBLIC_URL: "https://public.example.test",
  }), /public R2 URL/);
});

function reference(path) {
  const text = readFileSync(new URL(path, import.meta.url), "utf8");
  const keys = [...text.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(match => match[1]);
  const settings = dotenv.parse(text);
  assert.equal(keys.length, Object.keys(settings).length, path);
  for (const key of keys) {
    if (/(?:SECRET|PASSWORD$|API_KEY$|_TOKEN$|ENCRYPTION_KEY(?:_V\d+)?$|ACCESS_KEY_ID|USERNAME|CLIENT_ID|DB_USER)/.test(key))
      assert.ok(!settings[key], key + " must be empty");
  }
  return settings;
}

test("environment references cover runtime reads, gateway families and deployment settings", () => {
  const backend = reference("../.env.example");
  const frontend = reference("../../frontend/.env.example");
  const render = reference("../../render.env.example");
  for (const key of Object.keys(render))
    assert.ok(key === "NODE_VERSION" || key in backend, key);
  const testInputs = dotenv.parse(readFileSync(new URL("../.env.example", import.meta.url), "utf8")
    .replace(/^# (?=[A-Z0-9_]+=)/gm, ""));
  for (const [path, settings] of [["../src/", backend], ["../scripts/", backend], ["../tests/", testInputs], ["../../frontend/src/", frontend]]) {
    const dir = new URL(path, import.meta.url);
    for (const file of readdirSync(dir, { recursive: true })) {
      if (!/\.[cm]?jsx?$/.test(file)) continue;
      const source = readFileSync(new URL(file.replaceAll("\\", "/"), dir), "utf8");
      const scope = file.endsWith("setupEnv.js") ? testInputs : settings;
      const reads = scope === testInputs ? /\bprocess\.env\.([A-Z][A-Z0-9_]*)\b/g : /\benv\??\.([A-Z][A-Z0-9_]*)\b/g;
      for (const [, key] of source.matchAll(reads)) {
        if (settings === frontend && ["DEV", "BASE_URL"].includes(key)) continue;
        assert.ok(key in scope, file + " reads undocumented " + key);
      }
    }
  }
  for (const code of gatewayCodes) {
    const { prefix } = getPayinGateway(code);
    for (const suffix of ["MIN_AMOUNT", "MAX_AMOUNT", "CHECKOUT_METHODS_CONFIRMED", "UNIFORM_OPERATOR_CODES", "PROVIDER_MODE_MAP", "T1_MIN_DELAY_HOURS"])
      assert.ok("PAYTEAM_" + prefix + "_" + suffix in backend, prefix + suffix);
    if (code.startsWith("SILVER_"))
      assert.ok("PAYTEAM_" + prefix + "_PAYOUT_CLEARING" in backend);
    const provider = code === "PREMIUM_PG_3" ? prefix : code;
    for (const suffix of ["API_TOKEN", "ENABLED", "SETTLEMENT_CONFIRMED"])
      assert.ok("NIXASOFT_" + provider + "_" + suffix in backend);
  }
  for (const family of ["IDENTITY", "PROVIDER_SESSION"])
    for (const scope of ["DEV", "TEST", "PROD"])
      assert.ok("KYC_" + family + "_" + scope + "_ENCRYPTION_KEY_V1" in backend);
  for (const channel of ["EMAIL", "SMS"])
    for (const suffix of ["API_KEY", "URL"])
      assert.ok("AUTH_RECOVERY_" + channel + "_" + suffix in backend);
});

test("Render template fails closed and accepts synthetic production integration settings", () => {
  const template = reference("../../render.env.example");
  assert.throws(() => validateProductionIntegrations(template));
  for (const n of [2, 5]) {
    assert.equal(template["NIXASOFT_SILVER_PG_" + n + "_ENABLED"], "false");
    assert.equal(template["PAYTEAM_PG" + n + "_STATUS_METHODS_CONFIRMED"], "false");
  }
  const env = { ...template };
  for (const key of Object.keys(env)) {
    if (!env[key] && productionEnv[key]) env[key] = productionEnv[key];
  }
  Object.assign(env, {
    CORS_ORIGINS: "https://host.example.test", REDIS_HOST: "127.0.0.1",
    REDIS_PASSWORD: "synthetic", KYC_OTP_SECRET: "x".repeat(40),
    MOBIROUTE_TEMPLATE_ID: "synthetic", MOBIROUTE_OTP_TEMPLATE: "Code {{OTP}}",
  });
  assert.throws(() => validateProductionIntegrations(env), /private bucket/);
  env.CLOUDFLARE_R2_KYC_APPROVED = "true";
  assert.equal(validateProductionIntegrations(env), true);
  assertProductionPayinConfiguration(env);
  assert.equal(getRedisConfig(env).port, 6379);
  assert.equal(getOtpConfig(env).expirySeconds, 300);
  assert.doesNotThrow(() => createMobirouteLoginSender({ env }));
});
