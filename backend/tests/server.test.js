import assert from "node:assert/strict";
import { test } from "node:test";
import { start } from "../src/server.js";

test("application startup rejects development signature bypass in production", async () => {
  const names = [
    "APP_ENV",
    "NODE_ENV",
    "IDTO_PROVIDER_MODE",
    "IDTO_SKIP_XML_SIGNATURE_VERIFICATION",
    "IDTO_DEV_UNVERIFIED_DATABASE",
    "DB_HOST",
    "DB_NAME",
  ];
  const previous = Object.fromEntries(
    names.map((name) => [name, process.env[name]]),
  );
  const previousExitCode = process.exitCode;
  Object.assign(process.env, {
    APP_ENV: "production",
    NODE_ENV: "production",
    IDTO_PROVIDER_MODE: "idto",
    IDTO_SKIP_XML_SIGNATURE_VERIFICATION: "true",
    IDTO_DEV_UNVERIFIED_DATABASE: "true",
    DB_HOST: "127.0.0.1",
    DB_NAME: "payteam_test",
  });

  try {
    assert.equal(await start(), null);
    assert.equal(process.exitCode, 1);
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
    process.exitCode = previousExitCode;
  }
});

test("startup rejects conflicting production and development settings", async (t) => {
  t.mock.method(console, "error", () => {});
  const previous = {
    APP_ENV: process.env.APP_ENV,
    NODE_ENV: process.env.NODE_ENV,
  };
  const exitCode = process.exitCode;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    process.exitCode = exitCode;
  });
  Object.assign(process.env, {
    APP_ENV: "development",
    NODE_ENV: "production",
  });
  assert.equal(await start(), null);
  assert.equal(process.exitCode, 1);
  assert.match(
    console.error.mock.calls[0].arguments[1],
    /APP_ENV and NODE_ENV must match/,
  );
});


test("startup rejects enabled misconfigured pay-in and prohibited fee waiver before database initialization", async t => {
  t.mock.method(console, "error", () => {});
  const previous = process.env;
  const exitCode = process.exitCode;
  t.after(() => { process.env = previous; process.exitCode = exitCode; });
  const base = { ...previous, APP_ENV: "production", NODE_ENV: "production",
    PAYTEAM_PAYIN_ROUTES_ENABLED: "true", PAYTEAM_PAYIN_CALLBACKS_ENABLED: "false",
    NIXASOFT_SILVER_PG_5_ENABLED: "true", NIXASOFT_SILVER_PG_5_API_TOKEN: "",
    DMT_DEV_VERIFICATION_FEE_WAIVER: "false" };
  process.env = base;
  assert.equal(await start(), null);
  assert.equal(process.exitCode, 1);
  assert.match(console.error.mock.calls[0].arguments[1], /SILVER_PG_5 is enabled/);
  process.env = { ...base, PAYTEAM_PAYIN_ROUTES_ENABLED: "false", PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "false", DMT_DEV_VERIFICATION_FEE_WAIVER: "true" };
  assert.equal(await start(), null);
  assert.match(console.error.mock.calls[1].arguments[1], /DMT_DEV_VERIFICATION_FEE_WAIVER is prohibited/);
});
