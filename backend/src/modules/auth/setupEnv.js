// Shared unit-test bootstrap. Preloaded by npm test, and imported by individual
// suites that need application modules. Never load or reuse development secrets.
// Real integration tests must be run separately with their disposable fixtures.
const integrationRequested = process.env.CATALOGUE_TEST_DATADIR ||
  process.env.SCHEME_MANAGEMENT_MYSQL_TEST === "1";
if (integrationRequested) {
  throw new Error("Run opt-in MySQL integration test files directly with their isolated fixture configuration, not the unit-test bootstrap.");
}

// Remove inherited service credentials, URLs, and configuration. Tests that
// exercise a provider explicitly configure synthetic values and mock its I/O.
const isolatedPrefixes = /^(?:DB_|REDIS_|IDTO_|CLOUDFLARE_R2_|AUTH_RECOVERY_|MOBIROUTE_|JWT_|BCRYPT_|PAYTEAM_KYC_|PAYTEAM_AADHAAR_|NIXASOFT_|PAYTEAM_SILVER_PG5_|PAYTEAM_PG\d+_|PAYTEAM_PREMIUM_PG\d+_|PAYTEAM_PAYIN_|INSPAY_|BBPS_)/i;
for (const key of Object.keys(process.env)) {
  if (isolatedPrefixes.test(key) || key === "PUBLIC_BACKEND_URL") delete process.env[key];
}

Object.assign(process.env, {
  APP_ENV: "test",
  BBPS_READ_ENABLED: "false",
  PAYTEAM_PAYIN_ROUTES_ENABLED: "false",
  PAYTEAM_PG1_CALLBACK_PRICING: "false",
  DMT_DEV_VERIFICATION_FEE_WAIVER: "false",
  NODE_ENV: "test",
  PAYTEAM_LIVE_KYC_ENABLED: "false",
  PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "false",
  NIXASOFT_SILVER_PG_5_ENABLED: "false",
  JWT_SECRET: "unit-test-secret-that-is-longer-than-32-characters",
  JWT_EXPIRES_IN: "1h",
  DB_HOST: "127.0.0.1",
  DB_PORT: "1",
  DB_USER: "unit_test_user",
  DB_PASSWORD: "unit-test-only-password",
  DB_NAME: "payteam_auth_unit_test_database",
  REDIS_HOST: "127.0.0.1",
  REDIS_PORT: "1",
  REDIS_KEY_PREFIX: "payteam:unit-test",
  KYC_OTP_SECRET: "unit-test-kyc-otp-secret-with-at-least-32-bytes",
});
delete process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
