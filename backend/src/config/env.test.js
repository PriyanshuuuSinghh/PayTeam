import assert from "node:assert/strict";
import test from "node:test";
import { getOtpConfig, getRedisConfig } from "./env.js";

test("development Redis defaults are loopback-only and use the PayTeam namespace", () => {
  assert.deepEqual(getRedisConfig({ APP_ENV: "development" }), {
    host: "127.0.0.1",
    port: 6379,
    password: "",
    keyPrefix: "payteam:development",
    respVersion: 2,
  });
});

test("test and production environments still require an explicit Redis host and PayTeam prefix", () => {
  assert.throws(() => getRedisConfig({ APP_ENV: "test" }), /REDIS_HOST is required/);
  assert.throws(() => getRedisConfig({ APP_ENV: "production", REDIS_HOST: "127.0.0.1" }), /REDIS_KEY_PREFIX is required/);
});

test("KYC OTP secret remains mandatory and has no development fallback", () => {
  assert.throws(() => getOtpConfig({ APP_ENV: "development" }), /KYC_OTP_SECRET is required/);
});
