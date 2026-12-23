import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

// --import accepts a module URL; native Windows paths are parsed as c: URLs.
const setup = new URL("../src/modules/auth/setupEnv.js", import.meta.url).href;
const run = (extra, script) => spawnSync(process.execPath, [
  "--import", setup, "--input-type=module", "-e", script,
], {
  env: { ...process.env, CATALOGUE_TEST_DATADIR: "", SCHEME_MANAGEMENT_MYSQL_TEST: "0", ...extra },
  encoding: "utf8",
  timeout: 5000,
});

test("unit-test bootstrap overrides inherited live KYC and database configuration", () => {
  const result = run({
    APP_ENV: "development", NODE_ENV: "development", PAYTEAM_LIVE_KYC_ENABLED: "true",
    DB_HOST: "live-db.invalid", DB_SSL_CA: "live-ca.pem", REDIS_HOST: "live-redis.invalid",
    IDTO_API_KEY: "synthetic-inherited-provider-secret", CLOUDFLARE_R2_SECRET_ACCESS_KEY: "synthetic-inherited-cloud-secret",
    PUBLIC_BACKEND_URL: "https://live-backend.invalid", AUTH_RECOVERY_EMAIL_URL: "https://live-recovery.invalid",
    JWT_SECRET: "synthetic-inherited-jwt-secret",
    PAYTEAM_PG2_STATUS_METHODS_CONFIRMED: "true", PAYTEAM_PG5_PAYOUT_CLEARING: "synthetic",
  }, `
    import assert from "node:assert/strict";
    assert.equal(process.env.APP_ENV, "test");
    assert.equal(process.env.NODE_ENV, "test");
    assert.equal(process.env.PAYTEAM_LIVE_KYC_ENABLED, "false");
    assert.equal(process.env.PAYTEAM_PG2_STATUS_METHODS_CONFIRMED, undefined);
    assert.equal(process.env.PAYTEAM_PG5_PAYOUT_CLEARING, undefined);
    assert.equal(process.env.DB_HOST, "127.0.0.1");
    assert.equal(process.env.DB_PORT, "1");
    assert.equal(process.env.REDIS_HOST, "127.0.0.1");
    assert.equal(process.env.REDIS_PORT, "1");
    for (const key of ["DB_SSL_CA", "IDTO_API_KEY", "CLOUDFLARE_R2_SECRET_ACCESS_KEY", "PUBLIC_BACKEND_URL", "AUTH_RECOVERY_EMAIL_URL"]) {
      assert.equal(process.env[key], undefined);
    }
    assert.notEqual(process.env.JWT_SECRET, "synthetic-inherited-jwt-secret");
  `);
  assert.equal(result.status, 0, result.stderr || String(result.error || ""));
});

test("unit-test bootstrap refuses to overwrite an explicit MySQL integration fixture", () => {
  const result = run({ SCHEME_MANAGEMENT_MYSQL_TEST: "1" }, "throw Error('should never run')");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Run opt-in MySQL integration test files directly/);
});
