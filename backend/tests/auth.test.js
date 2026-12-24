import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import "../src/modules/auth/setupEnv.js";

import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import pool from "../src/config/db.js";
import redisConnection from "../src/config/redis.js";
import authModel from "../src/modules/auth/auth.model.js";
import authController from "../src/modules/auth/auth.controller.js";
import authService from "../src/modules/auth/auth.service.js";
import { refreshBrowserActivity } from "../src/modules/auth/browserSession.js";
import recoveryDelivery from "../src/modules/auth/recoveryDelivery.js";
import app from "../src/app.js";
import { auditMonitor } from "../src/modules/admin/security-logs/securityLogs.reliability.js";
import { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } from "../src/config/auth.js";
import { requireAuth } from "../src/middlewares/auth.middleware.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import { createRateLimiter } from "../src/middlewares/authRateLimit.middleware.js";
import {
  normalizeIdentifier,
  validateRegister,
  validateLoginOtp,
  validateResendLoginOtp,
  validateLogin,
  validateForgotPassword,
  validateRecoveryOtp,
  validateResetPassword,
  validateChangePassword,
} from "../src/modules/auth/auth.validator.js";

function activeUser(overrides = {}) {
  return {
    id: "42",
    name: "Example User",
    email: "user@example.com",
    mobile: "+14155552671",
    email_verified_at: new Date("2026-01-01T00:00:00Z"),
    mobile_verified_at: new Date("2026-01-01T00:00:00Z"),
    password_hash:
      "$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy",
    token_version: 0,
    role_id: 1,
    company_id: null,
    parent_id: null,
    status: "active",
    role_name: "Admin",
    company_name: null,
    ...overrides,
  };
}

function resetDestinationHash(email) {
  return crypto
    .createHmac("sha256", getAuthConfig().secret)
    .update(JSON.stringify(["payteam:recovery-destination", "email", email]))
    .digest("hex");
}

// Exercise login and session issuance with an in-memory challenge store.
function mockLoginOtp(t) {
  const env = {
    APP_ENV: "development",
    NODE_ENV: "development",
    REDIS_HOST: "127.0.0.1",
    REDIS_KEY_PREFIX: "payteam:unit-test",
    CORS_ORIGINS: "http://localhost:5173",
    BROWSER_SESSION_SECURE: "false",
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const records = new Map();
  const sessions = new Map();
  let failLogout = false;
  let otp;
  t.mock.method(console, "info", (message) => {
    const match = /^\[PayTeam DEVELOPMENT LOGIN OTP\] (\d{6})$/.exec(message);
    if (match) otp = match[1];
  });
  const challenges = {
    async issue(user, { deliveryMode } = {}) {
      const loginToken = `${user.id}.${crypto.randomBytes(32).toString("base64url")}`;
      const record = {
        loginToken,
        otp: "123456",
        expiresIn: 300,
        userId: String(user.id),
        version: user.token_version,
        mobile: user.mobile,
        deliveryMode,
      };
      records.set(loginToken, record);
      return record;
    },
    async confirmDelivery({ loginToken }) {
      records.get(loginToken).delivered = true;
      return true;
    },
    parseToken(loginToken) {
      return records.get(loginToken) ?? null;
    },
    matchesAccount(user, record) {
      return (
        user.token_version === record.version && user.mobile === record.mobile
      );
    },
    matchesSmsAccount(user, record) {
      return record.deliveryMode === "sms" && this.matchesAccount(user, record);
    },
    async resend(loginToken, user, { deliveryMode } = {}) {
      const record = records.get(loginToken);
      if (!record || !this.matchesAccount(user, record)) return null;
      Object.assign(record, {
        otp: "234567",
        expiresIn: 240,
        delivered: false,
        deliveryMode,
      });
      return record;
    },
    async verify(loginToken, code) {
      const record = records.get(loginToken);
      if (!record?.delivered || record.otp !== code) return null;
      records.delete(loginToken);
      return record;
    },
  };
  t.mock.method(authModel, "getLoginOtpStore", () => challenges);
  t.mock.method(redisConnection, "getRedisClient", async () => ({
    async get(key) {
      return sessions.get(key) ?? null;
    },
    async mGet(keys) {
      return keys.map((key) => sessions.get(key) ?? null);
    },
    async del(key) {
      if (failLogout) throw new Error("local test Redis error");
      return Number(sessions.delete(key));
    },
    async eval(
      _script,
      { keys: [sessionKey, activeKey, previousKey], arguments: args },
    ) {
      assert.match(sessionKey, /:browser-session:[a-f0-9]{64}$/);
      assert.match(activeKey, /:active-browser-session:[1-9]\d*$/);
      if (args.length === 2) {
        const [value, ttl] = args;
        assert.equal(ttl, "300000");
        if (sessions.has(sessionKey)) return 0;
        sessions.set(sessionKey, value);
        sessions.set(activeKey, sessionKey);
        if (previousKey && previousKey !== sessionKey)
          sessions.delete(previousKey);
        return 1;
      }
      if (args.length === 3) {
        const [timestamp, tag, remaining] = args;
        const now = Number(timestamp);
        const session = JSON.parse(sessions.get(sessionKey) ?? "null");
        if (
          !session ||
          session.tag !== tag ||
          session.idleExpiresAt <= now ||
          session.expiresAt <= now
        )
          return 0;
        const active = sessions.get(activeKey);
        if (!active) return 0;
        if (active !== sessionKey) return -1;
        const deadline = Math.min(session.expiresAt, now + Number(remaining));
        session.idleExpiresAt = Math.max(session.idleExpiresAt, deadline);
        sessions.set(sessionKey, JSON.stringify(session));
        return session.idleExpiresAt;
      }
      assert.equal(args.length, 0);
      if (failLogout) throw new Error("local test Redis error");
      if (sessions.get(activeKey) === sessionKey) sessions.delete(activeKey);
      return Number(sessions.delete(sessionKey));
    },
  }));
  return {
    get otp() {
      assert.match(otp, /^\d{6}$/);
      return otp;
    },
    sessions,
    setLogoutFailure(value) {
      failLogout = value;
    },
  };
}

function validate(middleware, body) {
  const req = { body };
  let error;
  middleware(req, {}, (nextError) => {
    error = nextError;
  });
  return { req, error };
}

async function runAuth(authorization) {
  const req = { get: () => authorization };
  let error;
  await requireAuth(req, {}, (nextError) => {
    error = nextError;
  });
  return { req, error };
}

test("normalizes valid email/mobile identifiers and rejects malformed values", () => {
  assert.deepEqual(normalizeIdentifier(" User@Example.com "), {
    identifier: "user@example.com",
    type: "email",
  });
  assert.deepEqual(normalizeIdentifier(" +14155552671 "), {
    identifier: "+14155552671",
    type: "mobile",
  });
  assert.equal(normalizeIdentifier("bad"), null);
  assert.equal(normalizeIdentifier("first..last@example.com"), null);
  assert.equal(normalizeIdentifier("first@example..com"), null);
  assert.equal(normalizeIdentifier("5551234567 OR 1=1"), null);
});

test("validators reject missing, oversized, and unexpected input", () => {
  assert.equal(validate(validateLogin, {}).error.code, "VALIDATION_ERROR");
  assert.equal(
    validate(validateLogin, {
      identifier: "user@example.com",
      password: "x".repeat(73),
    }).error.code,
    "VALIDATION_ERROR",
  );
  assert.equal(
    validate(validateLogin, {
      identifier: "user@example.com",
      password: "secret123",
      role: "Admin",
    }).error.code,
    "VALIDATION_ERROR",
  );
  assert.equal(
    validate(validateForgotPassword, {}).error.code,
    "VALIDATION_ERROR",
  );
  assert.equal(
    validate(validateForgotPassword, { identifier: "12345" }).error.code,
    "VALIDATION_ERROR",
  );
  for (const identifier of [
    "9876543210",
    "+919876543210",
    "09876543210",
    "+91 98765-43210",
  ]) {
    assert.deepEqual(
      validate(validateForgotPassword, { identifier }).req.validatedBody,
      { identifier: "+919876543210", type: "mobile" },
    );
  }
  assert.deepEqual(
    validate(validateForgotPassword, { identifier: " User@Example.com " }).req
      .validatedBody,
    { identifier: "user@example.com", type: "email" },
  );
  assert.equal(
    validate(validateResetPassword, {
      token: "bad",
      otp: "12345x",
      password: "short",
    }).error.code,
    "VALIDATION_ERROR",
  );
});

test("auth configuration rejects missing or weak JWT secrets", () => {
  const previous = process.env.JWT_SECRET;
  const previousExpiry = process.env.JWT_EXPIRES_IN;
  delete process.env.JWT_SECRET;
  assert.throws(() => getAuthConfig(), /JWT_SECRET/);
  process.env.JWT_SECRET = previous;
  process.env.JWT_EXPIRES_IN = "999999999999999999999h";
  assert.throws(() => getAuthConfig(), /JWT_EXPIRES_IN/);
  process.env.JWT_EXPIRES_IN = previousExpiry;
  assert.equal(getAuthConfig().bcryptSaltRounds, 12);
});

test("login SQL selects only authentication fields and parameterizes identifiers", async () => {
  const originalExecute = pool.execute;
  let sql;
  let values;

  pool.execute = async (query, params) => {
    sql = query;
    values = params;
    return [[activeUser()]];
  };

  try {
    await authModel.findUserByIdentifier("user@example.com", "email");

    for (const field of [
      "id",
      "email",
      "mobile",
      "password_hash",
      "role_id",
      "status",
      "token_version",
      "email_verified_at",
      "mobile_verified_at",
    ]) {
      assert.ok(sql.includes("u." + field), field);
    }
    assert.doesNotMatch(sql, /\bJOIN\b|kyc_cases|company_name|parent_id/i);

    assert.match(sql, /WHERE u\.email = \?/);
    assert.deepEqual(values, ["user@example.com"]);

    assert.doesNotMatch(
      sql,
      /u\.full_name|u\.parent_user_id|c\.company_name|r\.slug/,
    );
  } finally {
    pool.execute = originalExecute;
  }
});

test("database startup verification accepts Oracle MySQL metadata and rejects MariaDB", async () => {
  const originalQuery = pool.query;
  try {
    pool.query = async () => [
      [{ version: "26.7.0", versionComment: "MySQL Community Server - GPL" }],
    ];
    assert.deepEqual(await pool.verifyOracleMySql(), {
      version: "26.7.0",
      versionComment: "MySQL Community Server - GPL",
    });
    pool.query = async () => [
      [
        {
          version: "10.4.32-MariaDB",
          versionComment: "mariadb.org binary distribution",
        },
      ],
    ];
    await assert.rejects(pool.verifyOracleMySql(), /not Oracle MySQL/);
  } finally {
    pool.query = originalQuery;
  }
});

test("database config requires explicit connection values and rejects invalid ports", () => {
  const previous = process.env.DB_PORT;
  delete process.env.DB_PORT;
  assert.throws(
    () => pool.getDatabaseConfig(),
    /Missing required database configuration/,
  );
  process.env.DB_PORT = "3306.5";
  assert.throws(
    () => pool.getDatabaseConfig(),
    /DB_PORT must be a valid TCP port/,
  );
  process.env.DB_PORT = previous;
});

test("browser OTP uses a lightweight active-account read", async (t) => {
  const delivery = mockLoginOtp(t);
  const account = activeUser({
    password_hash: await bcrypt.hash("correct-password", 4),
  });
  t.mock.method(authModel, "findUserByIdentifier", async () => account);
  t.mock.method(authModel, "findLoginAccountById", async () => account);
  const read = t.mock.method(
    authModel,
    "findActiveUserById",
    async (id, version, options) => {
      assert.equal(id, account.id);
      assert.equal(version, account.token_version);
      assert.deepEqual(options, { includeProfile: false });
      return { id, role_id: account.role_id, status: account.status };
    },
  );
  const challenge = await authService.login({
    identifier: account.email,
    type: "email",
    password: "correct-password",
  });
  const session = await authService.verifyLoginOtp(
    { loginToken: challenge.loginToken, otp: delivery.otp },
    { browser: true },
  );
  assert.deepEqual(session, {
    subject: account.id,
    version: account.token_version,
  });
  assert.equal(read.mock.callCount(), 1);
});

test("lightweight account SQL keeps role, active status and credential-version checks", async (t) => {
  const row = { id: "42", role_id: 1, status: "active" };
  t.mock.method(pool, "execute", async (sql, params) => {
    assert.match(sql, /SELECT u\.id, u\.role_id, u\.status/);
    assert.match(sql, /JOIN roles r ON r\.id = u\.role_id/);
    assert.match(sql, /u\.status = 'active' AND u\.token_version = \?/);
    assert.doesNotMatch(sql, /kyc_cases|kyc_steps|companies|password_hash/);
    assert.deepEqual(params, ["42", 0]);
    return [[row]];
  });
  assert.deepEqual(
    await authModel.findActiveUserById("42", 0, { includeProfile: false }),
    row,
  );
});

test("superseded login challenge returns invalid OTP rather than storage failure", async (t) => {
  mockLoginOtp(t);
  const account = activeUser({
    password_hash: await bcrypt.hash("correct-password", 4),
  });
  t.mock.method(authModel, "findUserByIdentifier", async () => account);
  t.mock.method(
    authModel.getLoginOtpStore(),
    "confirmDelivery",
    async () => false,
  );
  await assert.rejects(
    authService.login({
      identifier: account.email,
      type: "email",
      password: "correct-password",
    }),
    { statusCode: 401, code: "INVALID_LOGIN_OTP" },
  );
});

test("equivalent Indian mobile identifiers share one rate-limit bucket", async () => {
  const hashes = [];
  const limiter = createRateLimiter({
    incrementCounter: async (hash) => {
      hashes.push(hash);
      return 1;
    },
  })("login");
  for (const identifier of [
    "9876543210",
    "09876543210",
    "919876543210",
    "+919876543210",
  ]) {
    await limiter(
      { ip: "127.0.0.1", body: { identifier } },
      { set() {} },
      (error) => {
        assert.equal(error, undefined);
      },
    );
  }
  assert.equal(hashes.length, 8);
  assert.equal(new Set(hashes).size, 2);
  assert.equal(new Set(hashes.filter((_, index) => index % 2 === 1)).size, 1);
});

test("both roles support email and mobile login and require OTP before JWT issuance", async (t) => {
  const delivery = mockLoginOtp(t);
  const hash = await bcrypt.hash("correct-password", 4);
  for (const [roleId, identifier, type] of [
    [1, "user@example.com", "email"],
    [1, "+919876543210", "mobile"],
    [2, "user@example.com", "email"],
    [2, "+919876543210", "mobile"],
  ]) {
    const account = activeUser({ role_id: roleId, password_hash: hash });
    const originalFind = authModel.findUserByIdentifier;
    const originalAccount = authModel.findLoginAccountById;
    const originalProfile = authModel.findActiveUserById;
    authModel.findUserByIdentifier = async () => account;
    authModel.findLoginAccountById = async () => account;
    authModel.findActiveUserById = async () => account;
    try {
      const challenge = await authService.login({
        identifier,
        type,
        password: "correct-password",
      });
      assert.equal(challenge.otpRequired, true);
      assert.equal(challenge.deliveryMode, "development_console");
      assert.equal(challenge.expiresIn, 300);
      assert.equal(Object.hasOwn(challenge, "accessToken"), false);
      assert.equal(Object.hasOwn(challenge, "otp"), false);
      const wrongOtp = delivery.otp === "000000" ? "000001" : "000000";
      await assert.rejects(
        authService.verifyLoginOtp({
          loginToken: challenge.loginToken,
          otp: wrongOtp,
        }),
        { code: "INVALID_LOGIN_OTP" },
      );
      const resent = await authService.resendLoginOtp({
        loginToken: challenge.loginToken,
      });
      assert.equal(resent.otpRequired, true);
      assert.equal(resent.deliveryMode, "development_console");
      assert.equal(resent.expiresIn, 240);
      const credentials = { loginToken: resent.loginToken, otp: delivery.otp };
      const result = await authService.verifyLoginOtp(credentials);
      const payload = jwt.verify(result.accessToken, getAuthConfig().secret, {
        algorithms: ["HS256"],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
      assert.equal(payload.sub, "42");
      assert.equal(payload.ver, 0);
      assert.equal(result.user.role_id, roleId);
      assert.equal(JSON.stringify(result).includes(hash), false);
      await assert.rejects(authService.verifyLoginOtp(credentials), {
        code: "INVALID_LOGIN_OTP",
      });
    } finally {
      authModel.findUserByIdentifier = originalFind;
      authModel.findLoginAccountById = originalAccount;
      authModel.findActiveUserById = originalProfile;
    }
  }
});

test("admin OTP login fails closed without a delivery provider or challenge storage", async (t) => {
  mockLoginOtp(t);
  const account = activeUser({
    password_hash: await bcrypt.hash("correct-password", 4),
  });
  t.mock.method(authModel, "findUserByIdentifier", async () => account);
  const credentials = {
    identifier: "user@example.com",
    type: "email",
    password: "correct-password",
  };
  process.env.APP_ENV = process.env.NODE_ENV = "production";
  await assert.rejects(authService.login(credentials), { statusCode: 503 });
  process.env.APP_ENV = process.env.NODE_ENV = "development";
  t.mock.method(authModel.getLoginOtpStore(), "issue", async () => {
    throw new Error("MySQL unavailable");
  });
  await assert.rejects(authService.login(credentials), { statusCode: 503 });
});

test("configured login SMS uses the registered number and confirms the challenge only after acceptance", async (t) => {
  mockLoginOtp(t);
  const account = activeUser({
    mobile: "+919876543210",
    password_hash: await bcrypt.hash("correct-password", 4),
  });
  t.mock.method(authModel, "findUserByIdentifier", async () => account);
  const smsEnv = {
    MOBIROUTE_API_URL: "https://sms.example.test/domestic/sendsms/bulksms.php",
    MOBIROUTE_USERNAME: "unit-user",
    MOBIROUTE_PASSWORD: "unit-password",
    MOBIROUTE_TYPE: "TEXT",
    MOBIROUTE_SENDER_ID: "SENDER",
    MOBIROUTE_ENTITY_ID: "entity",
    MOBIROUTE_TEMPLATE_ID: "template",
    MOBIROUTE_OTP_TEMPLATE: "Your code is {{OTP}}.",
  };
  Object.assign(process.env, smsEnv);
  t.after(() => {
    for (const key of Object.keys(smsEnv)) delete process.env[key];
  });
  const store = authModel.getLoginOtpStore();
  const confirm = t.mock.method(store, "confirmDelivery");
  let providerBody = "ERR_PARAMETER";
  let timeout = false;
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(Object.fromEntries(url.searchParams));
    if (timeout) throw new DOMException("synthetic failure", "TimeoutError");
    return new Response(providerBody);
  });

  const input = {
    identifier: account.email,
    type: "email",
    password: "correct-password",
  };
  await assert.rejects(authService.login(input), { statusCode: 503 });
  assert.equal(confirm.mock.callCount(), 0);
  timeout = true;
  await assert.rejects(authService.login(input), { statusCode: 503 });
  assert.equal(confirm.mock.callCount(), 0);
  timeout = false;
  providerBody = "SUCCESS|test-reference";
  const challenge = await authService.login(input);
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(challenge.otpRequired, true);
  assert.equal(challenge.deliveryMode, "sms");
  assert.equal(Object.hasOwn(challenge, "otp"), false);
  assert.deepEqual(
    requests.map(({ mobile, message }) => [mobile, message]),
    [
      ["919876543210", "Your code is 123456."],
      ["919876543210", "Your code is 123456."],
      ["919876543210", "Your code is 123456."],
    ],
  );
});

test("successful real SMS login records the current mobile once; development OTP and stale challenges do not", async (t) => {
  mockLoginOtp(t);
  const account = activeUser({
    mobile: "+919876543210", mobile_verified_at: null,
    password_hash: await bcrypt.hash("correct-password", 4),
  });
  t.mock.method(authModel, "findUserByIdentifier", async () => ({ ...account }));
  t.mock.method(authModel, "findLoginAccountById", async () => ({ ...account }));
  t.mock.method(authModel, "findActiveUserById", async () => ({ ...account }));
  const mark = t.mock.method(authModel, "markLoginMobileVerified", async (verified) => {
    assert.equal(verified.mobile, account.mobile);
    assert.equal(verified.token_version, account.token_version);
    account.mobile_verified_at = new Date();
    return true;
  });
  const input = { identifier: account.email, type: "email", password: "correct-password" };
  const verify = (challenge, otp = "123456") =>
    authService.verifyLoginOtp({ loginToken: challenge.loginToken, otp }, { browser: true });
  const consoleChallenge = await authService.login(input);
  await verify(consoleChallenge);
  assert.equal(mark.mock.callCount(), 0);

  const smsEnv = {
    MOBIROUTE_API_URL: "https://sms.example.test/domestic/sendsms/bulksms.php",
    MOBIROUTE_USERNAME: "fixture-user", MOBIROUTE_PASSWORD: "fixture-password",
    MOBIROUTE_TYPE: "TEXT", MOBIROUTE_SENDER_ID: "SENDER",
    MOBIROUTE_ENTITY_ID: "entity", MOBIROUTE_TEMPLATE_ID: "template",
    MOBIROUTE_OTP_TEMPLATE: "Your code is {{OTP}}.",
  };
  Object.assign(process.env, smsEnv);
  t.after(() => { for (const key of Object.keys(smsEnv)) delete process.env[key]; });
  t.mock.method(globalThis, "fetch", async () => new Response("SUCCESS|fixture"));
  const stale = await authService.login(input);
  account.mobile = "+919876543211";
  account.token_version++;
  await assert.rejects(verify(stale), { code: "INVALID_LOGIN_OTP" });
  assert.equal(mark.mock.callCount(), 0);
  const valid = await authService.login(input);
  await assert.rejects(verify(valid, "111111"), { code: "INVALID_LOGIN_OTP" });
  assert.equal(mark.mock.callCount(), 0);
  await verify(valid);
  assert.equal(mark.mock.callCount(), 1);
  await verify(await authService.login(input));
  assert.equal(mark.mock.callCount(), 1);
});

test("admin OTP cannot authenticate a blocked account", async (t) => {
  const delivery = mockLoginOtp(t);
  const account = activeUser({
    password_hash: await bcrypt.hash("correct-password", 4),
  });
  t.mock.method(authModel, "findUserByIdentifier", async () => account);
  t.mock.method(authModel, "findLoginAccountById", async () => ({
    ...account,
    status: "blocked",
  }));
  const challenge = await authService.login({
    identifier: "user@example.com",
    type: "email",
    password: "correct-password",
  });
  await assert.rejects(
    authService.verifyLoginOtp({
      loginToken: challenge.loginToken,
      otp: delivery.otp,
    }),
    { code: "INVALID_LOGIN_OTP" },
  );
});

test("login normalizes Indian mobile numbers across formats to canonical +91XXXXXXXXXX before lookup", async (t) => {
  mockLoginOtp(t);
  const originalFind = authModel.findUserByIdentifier;
  const hash = await bcrypt.hash("correct-password", 4);
  const lookups = [];
  authModel.findUserByIdentifier = async (identifier, type) => {
    lookups.push({ identifier, type });
    return activeUser({ mobile: "+919876543210", password_hash: hash });
  };

  try {
    const rawFormats = [
      "9876543210",
      "09876543210",
      "919876543210",
      "+919876543210",
    ];

    for (const raw of rawFormats) {
      const result = await authService.login({
        identifier: raw,
        type: "mobile",
        password: "correct-password",
      });
      assert.equal(result.otpRequired, true);
      assert.equal(Object.hasOwn(result, "accessToken"), false);
    }

    assert.equal(lookups.length, 4);
    for (const lookup of lookups) {
      assert.deepEqual(lookup, {
        identifier: "+919876543210",
        type: "mobile",
      });
    }
  } finally {
    authModel.findUserByIdentifier = originalFind;
  }
});

test("login preserves email identifiers without normalization changes", async (t) => {
  mockLoginOtp(t);
  const originalFind = authModel.findUserByIdentifier;
  const hash = await bcrypt.hash("correct-password", 4);
  let queriedIdentifier = null;
  authModel.findUserByIdentifier = async (identifier, type) => {
    queriedIdentifier = { identifier, type };
    return activeUser({ password_hash: hash });
  };

  try {
    await authService.login({
      identifier: "user@example.com",
      type: "email",
      password: "correct-password",
    });

    assert.deepEqual(queriedIdentifier, {
      identifier: "user@example.com",
      type: "email",
    });
  } finally {
    authModel.findUserByIdentifier = originalFind;
  }
});

test("wrong password, unknown user, missing hash, and inactive status share a generic failure", async () => {
  const originalFind = authModel.findUserByIdentifier;
  const hash = await bcrypt.hash("correct-password", 4);
  authModel.findUserByIdentifier = async (identifier) => {
    if (identifier === "missing@example.com") return null;
    if (identifier === "nohash@example.com")
      return activeUser({ password_hash: null });
    if (identifier === "suspended@example.com")
      return activeUser({ password_hash: hash, status: "suspended" });
    if (identifier === "pending@example.com")
      return activeUser({ password_hash: hash, status: "pending" });
    return activeUser({ password_hash: hash });
  };
  try {
    const cases = [
      ["user@example.com", "wrong-password"],
      ["missing@example.com", "correct-password"],
      ["nohash@example.com", "correct-password"],
      ["suspended@example.com", "correct-password"],
      ["pending@example.com", "correct-password"],
    ];
    const failures = [];
    for (const [identifier, password] of cases) {
      await assert.rejects(
        authService.login({ identifier, type: "email", password }),
        (error) => {
          failures.push([error.statusCode, error.code, error.message]);
          return true;
        },
      );
    }
    assert.equal(new Set(failures.map(JSON.stringify)).size, 1);
  } finally {
    authModel.findUserByIdentifier = originalFind;
  }
});

test("unknown-account login uses a dummy bcrypt hash at the configured cost and remains generic", async () => {
  const originalFind = authModel.findUserByIdentifier;
  const originalCompare = bcrypt.compare;
  let comparedHash;
  authModel.findUserByIdentifier = async () => null;
  bcrypt.compare = async (_password, hash) => {
    comparedHash = hash;
    return false;
  };
  try {
    await assert.rejects(
      authService.login({
        identifier: "missing@example.com",
        type: "email",
        password: "correct-password",
      }),
      (error) =>
        error.statusCode === 401 &&
        error.code === "INVALID_CREDENTIALS" &&
        error.message === "Invalid email/mobile or password",
    );
    assert.equal(
      bcrypt.getRounds(comparedHash),
      getAuthConfig().bcryptSaltRounds,
    );
  } finally {
    authModel.findUserByIdentifier = originalFind;
    bcrypt.compare = originalCompare;
  }
});

test("authentication database failures return a safe service-unavailable error", async () => {
  const originalFind = authModel.findUserByIdentifier;
  authModel.findUserByIdentifier = async () => {
    throw new Error("database credentials leaked");
  };
  try {
    await assert.rejects(
      authService.login({
        identifier: "user@example.com",
        type: "email",
        password: "correct-password",
      }),
      (error) =>
        error.statusCode === 503 &&
        error.code === "SERVICE_UNAVAILABLE" &&
        !error.message.includes("credentials"),
    );
  } finally {
    authModel.findUserByIdentifier = originalFind;
  }
});

test("JWT middleware enforces signature, expiry, and active account status", async () => {
  const originalActive = authModel.isUserActive;
  authModel.isUserActive = async () => true;
  const expired = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
    algorithm: "HS256",
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: -1,
    subject: "42",
  });
  try {
    for (const header of [
      undefined,
      "Basic abc",
      "Bearer invalid",
      `Bearer ${expired}`,
    ]) {
      const { error } = await runAuth(header);
      assert.equal(error.statusCode, 401);
    }
    const token = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
      algorithm: "HS256",
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      expiresIn: "1h",
      subject: "42",
    });
    const missingExpiry = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
      algorithm: "HS256",
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      subject: "42",
    });
    assert.equal(
      (await runAuth(`Bearer ${missingExpiry}`)).error.statusCode,
      401,
    );
    const missingSubject = jwt.sign({ ver: 0 }, getAuthConfig().secret, {
      algorithm: "HS256",
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      expiresIn: "1h",
    });
    assert.equal(
      (await runAuth(`Bearer ${missingSubject}`)).error.statusCode,
      401,
    );
    const [header, payload, signature] = token.split(".");
    const badSignature = `${header}.${payload}.${signature.startsWith("a") ? "b" : "a"}${signature.slice(1)}`;
    assert.equal(
      (await runAuth(`Bearer ${badSignature}`)).error.statusCode,
      401,
    );
    assert.deepEqual((await runAuth(`Bearer ${token}`)).req.user, { id: "42" });
    authModel.isUserActive = async () => false;
    assert.equal((await runAuth(`Bearer ${token}`)).error.statusCode, 401);
    authModel.isUserActive = async () => {
      throw new Error("database unavailable");
    };
    assert.equal((await runAuth(`Bearer ${token}`)).error.statusCode, 503);
  } finally {
    authModel.isUserActive = originalActive;
  }
});

test("health and auth endpoints respond with the documented authorization and safe-profile behavior", async (t) => {
  const delivery = mockLoginOtp(t);
  // Audit persistence has its own middleware and reliability suites.
  t.mock.method(auditMonitor, "run", async () => false);
  const originalActive = authModel.isUserActive;
  const originalFind = authModel.findActiveUserById;
  const originalFindByIdentifier = authModel.findUserByIdentifier;
  const originalIsAdmin = authModel.isAdmin;
  const originalExecute = pool.execute;
  const account = activeUser({
    password_hash: await bcrypt.hash("correct-password", 4),
  });
  t.mock.method(authModel, "findLoginAccountById", async () => account);
  authModel.isUserActive = async () => true;
  authModel.findActiveUserById = async () => activeUser({ created_at: "2026-12-15T00:00:00.000Z" });
  authModel.findUserByIdentifier = async () => account;
  let dashboardAccess = "admin";
  let dashboardAccessQueries = 0;
  pool.execute = async (sql, params) => {
    if (sql.includes("AS is_admin")) {
      dashboardAccessQueries++;
      assert.deepEqual(params, [String(account.id), account.token_version]);
      assert.match(sql, /r\.id = 1 AND r\.slug = 'AD'/);
      assert.match(sql, /u\.status = 'active'/);
      if (dashboardAccess === "unavailable")
        throw new Error("Database unavailable");
      return [
        dashboardAccess === "inactive"
          ? []
          : [{ is_admin: dashboardAccess === "admin" ? 1 : 0 }],
      ];
    }
    return sql.includes("SELECT request_count")
      ? [[{ request_count: 1 }]]
      : [{ affectedRows: 1 }];
  };
  const server = app.listen(0);
  try {
    assert.equal(app.get("trust proxy"), false);
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const unknown = await fetch(`${base}/api/not-a-route`);
    assert.equal(unknown.status, 404);
    const malformed = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).message, "Invalid request body");
    const oversizedBody = JSON.stringify({
      identifier: "user@example.com",
      password: "x".repeat(17 * 1024),
    });
    const oversized = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: oversizedBody,
    });
    assert.equal(oversized.status, 413);
    const noAuth = await fetch(`${base}/api/auth/me`);
    assert.equal(noAuth.status, 401);
    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        identifier: "user@example.com",
        password: "correct-password",
      }),
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json();
    assert.equal(JSON.stringify(loginBody).includes("password_hash"), false);
    assert.equal(loginBody.data.otpRequired, true);
    assert.equal(Object.hasOwn(loginBody.data, "accessToken"), false);
    const verified = await fetch(`${base}/api/auth/login/verify-otp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        loginToken: loginBody.data.loginToken,
        otp: delivery.otp,
      }),
    });
    assert.equal(verified.status, 200);
    const verifiedBody = await verified.json();
    assert.ok(verifiedBody.data.accessToken);
    const response = await fetch(`${base}/api/auth/me`, {
      headers: { authorization: `Bearer ${verifiedBody.data.accessToken}` },
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.name, "Example User");
    assert.equal(body.data.created_at, "2026-12-15T00:00:00.000Z");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(JSON.stringify(body).includes("password_hash"), false);
    const healthPath = `${base}/api/admin/platform-health`;
    const headers = {
      authorization: `Bearer ${verifiedBody.data.accessToken}`,
    };
    assert.equal((await fetch(healthPath)).status, 401);
    assert.equal(dashboardAccessQueries, 0);
    dashboardAccess = "inactive";
    assert.equal((await fetch(healthPath, { headers })).status, 401);
    dashboardAccess = "forbidden";
    assert.equal((await fetch(healthPath, { headers })).status, 403);
    dashboardAccess = "unavailable";
    assert.equal((await fetch(healthPath, { headers })).status, 503);
    dashboardAccess = "admin";
    const beforeHealthQueries = dashboardAccessQueries;
    // The read-only dashboard path must use only the combined lookup.
    const activeCheck = authModel.isUserActive;
    const roleCheck = authModel.isAdmin;
    let platformHealth;
    try {
      authModel.isUserActive = async () => {
        throw new Error("Unexpected active check");
      };
      authModel.isAdmin = async () => {
        throw new Error("Unexpected role check");
      };
      platformHealth = await fetch(healthPath, { headers });
    } finally {
      authModel.isUserActive = activeCheck;
      authModel.isAdmin = roleCheck;
    }
    assert.equal(dashboardAccessQueries, beforeHealthQueries + 1);
    assert.equal(platformHealth.status, 200);
    assert.equal(platformHealth.headers.get("cache-control"), "no-store");
    const { apiLatency } = (await platformHealth.json()).data;
    assert.ok(apiLatency.sampleCount > 0);
    assert.ok(Number.isFinite(apiLatency.p95Ms));
    await fetch(`${base}/api/health`);
    const next = await fetch(healthPath, { headers });
    assert.equal(
      (await next.json()).data.apiLatency.sampleCount,
      apiLatency.sampleCount,
    );

    const queuePath = `${base}/api/admin/kyc/queue-summary`;
    assert.equal((await fetch(queuePath)).status, 401);
    dashboardAccess = "forbidden";
    assert.equal((await fetch(queuePath, { headers })).status, 403);
    dashboardAccess = "admin";

    let queueRow = {
      total: 4,
      average_wait_seconds: "3600.5",
      under_one_hour: 1,
      one_to_six_hours: 1,
      over_six_hours: 1,
      unknown_wait: 1,
    };
    const execute = pool.execute;
    pool.execute = async (sql, params) => {
      if (!sql.includes("AS average_wait_seconds")) return execute(sql, params);
      assert.deepEqual(params, ["submitted", "under_review"]);
      assert.match(sql, /submitted_at <= UTC_TIMESTAMP\(\)/);
      assert.match(
        sql,
        /TIMESTAMPDIFF\(SECOND, submitted_at, UTC_TIMESTAMP\(\)\)/,
      );
      assert.match(sql, /wait_seconds < 3600/);
      assert.match(sql, /wait_seconds BETWEEN 3600 AND 21600/);
      assert.match(sql, /wait_seconds > 21600/);
      return [[queueRow]];
    };
    const queueResponse = await fetch(queuePath, { headers });
    assert.equal(queueResponse.status, 200);
    assert.equal(queueResponse.headers.get("cache-control"), "no-store");
    assert.deepEqual((await queueResponse.json()).data, {
      total: 4,
      averageWaitSeconds: 3600.5,
      distribution: {
        underOneHour: 1,
        oneToSixHours: 1,
        overSixHours: 1,
        unknownWait: 1,
      },
    });

    queueRow = {
      total: 0,
      average_wait_seconds: null,
      under_one_hour: 0,
      one_to_six_hours: 0,
      over_six_hours: 0,
      unknown_wait: 0,
    };
    const emptyQueue = await fetch(queuePath, { headers });
    assert.deepEqual((await emptyQueue.json()).data, {
      total: 0,
      averageWaitSeconds: null,
      distribution: {
        underOneHour: 0,
        oneToSixHours: 0,
        overSixHours: 0,
        unknownWait: 0,
      },
    });

    const businessPath = `${base}/api/admin/business-performance`;
    assert.equal((await fetch(businessPath)).status, 401);
    dashboardAccess = "forbidden";
    assert.equal((await fetch(businessPath, { headers })).status, 403);
    dashboardAccess = "admin";
    assert.equal(
      (await fetch(`${businessPath}?period=invalid`, { headers })).status,
      400,
    );

    const insightsPath = `${base}/api/admin/business-insights`;
    assert.equal((await fetch(insightsPath)).status, 401);
    dashboardAccess = "forbidden";
    assert.equal((await fetch(insightsPath, { headers })).status, 403);
    dashboardAccess = "admin";
    assert.equal(
      (await fetch(`${insightsPath}?period=invalid`, { headers })).status,
      400,
    );

    const accountSummaryPath = `${base}/api/admin/account-summary`;
    assert.equal((await fetch(accountSummaryPath)).status, 401);
    dashboardAccess = "forbidden";
    assert.equal((await fetch(accountSummaryPath, { headers })).status, 403);
    dashboardAccess = "admin";
    const executeWithQueue = pool.execute;
    pool.execute = async (sql, params) => {
      if (!sql.includes("AS has_retailer_role"))
        return executeWithQueue(sql, params);
      assert.match(sql, /k\.status = 'approved'/);
      assert.match(sql, /k\.status IN \('submitted', 'under_review'\)/);
      return [
        [
          {
            total: "3",
            active: "2",
            retailers: "0",
            has_retailer_role: "0",
            approved: "1",
            rejected: "0",
            awaiting_review: "1",
          },
        ],
      ];
    };
    const accountSummary = await fetch(accountSummaryPath, { headers });
    assert.equal(accountSummary.status, 200);
    assert.equal(accountSummary.headers.get("cache-control"), "no-store");
    assert.deepEqual((await accountSummary.json()).data, {
      total: 3,
      active: 2,
      retailers: null,
      approved: 1,
      rejected: 0,
      awaitingReview: 1,
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    authModel.isUserActive = originalActive;
    authModel.findActiveUserById = originalFind;
    authModel.findUserByIdentifier = originalFindByIdentifier;
    authModel.isAdmin = originalIsAdmin;
    pool.execute = originalExecute;
  }
});

test("forgot password stays generic and stores no token without an approved provider", async () => {
  const previousNodeEnv = process.env.APP_ENV;
  const originalConfigured = recoveryDelivery.isConfigured;
  const originalFind = authModel.findUserByIdentifier;
  const originalCreate = authModel.createPasswordReset;
  process.env.APP_ENV = process.env.NODE_ENV = "test";
  recoveryDelivery.isConfigured = () => false;
  authModel.findUserByIdentifier = async () => {
    throw new Error("must not enumerate accounts");
  };
  authModel.createPasswordReset = async () => {
    throw new Error("must not create an undeliverable token");
  };
  try {
    const result = await authService.forgotPassword({
      identifier: "user@example.com",
      type: "email",
    });
    assert.match(result.message, /If the account exists/);
    assert.deepEqual(Object.keys(result), ["message", "resetToken"]);
    assert.match(result.resetToken, /^[A-Za-z0-9_-]{43}$/);
  } finally {
    process.env.APP_ENV = process.env.NODE_ENV = previousNodeEnv;
    recoveryDelivery.isConfigured = originalConfigured;
    authModel.findUserByIdentifier = originalFind;
    authModel.createPasswordReset = originalCreate;
  }
});

test("configured recovery stores token and OTP hashes and returns a generic response", async () => {
  const previousNodeEnv = process.env.APP_ENV;
  const originalConfigured = recoveryDelivery.isConfigured;
  const originalSend = recoveryDelivery.sendPasswordReset;
  const originalFind = authModel.findUserByIdentifier;
  const originalCreate = authModel.createPasswordReset;
  let stored;
  let delivered;
  recoveryDelivery.isConfigured = () => true;
  recoveryDelivery.sendPasswordReset = async (payload) => {
    delivered = payload;
  };
  authModel.findUserByIdentifier = async (identifier, type) => {
    assert.equal(identifier, "user@example.com");
    assert.equal(type, "email");
    return activeUser({ email_verified_at: null });
  };
  authModel.createPasswordReset = async (payload) => {
    stored = payload;
    return new Date();
  };
  try {
    process.env.APP_ENV = process.env.NODE_ENV = "test";
    const result = await authService.forgotPassword({
      identifier: "user@example.com",
      type: "email",
    });
    assert.match(result.resetToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Object.hasOwn(delivered, "token"), false);
    assert.equal(
      stored.tokenHash,
      crypto.createHash("sha256").update(result.resetToken).digest("hex"),
    );
    assert.equal(
      stored.otpHash,
      crypto
        .createHmac("sha256", getAuthConfig().secret)
        .update(
          `payteam:password-reset:otp:${result.resetToken}:${delivered.otp}`,
        )
        .digest("hex"),
    );
    assert.equal(stored.otpTtlMinutes, 5);
    assert.equal(stored.destination, activeUser().mobile);
    assert.equal(stored.channel, "mobile");
    assert.equal(delivered.destination, stored.destination);
    assert.equal(delivered.type, stored.channel);
    assert.equal(stored.version, 0);
    assert.match(delivered.otp, /^\d{6}$/);
    assert.deepEqual(Object.keys(result), ["message", "resetToken"]);
    assert.equal(Object.hasOwn(result, "otp"), false);
  } finally {
    process.env.APP_ENV = process.env.NODE_ENV = previousNodeEnv;
    recoveryDelivery.isConfigured = originalConfigured;
    recoveryDelivery.sendPasswordReset = originalSend;
    authModel.findUserByIdentifier = originalFind;
    authModel.createPasswordReset = originalCreate;
  }
});

test("development recovery returns only the reset token and logs only the OTP", async () => {
  const previousNodeEnv = process.env.APP_ENV;
  const originalFind = authModel.findUserByIdentifier;
  const originalCreate = authModel.createPasswordReset;
  const originalInfo = console.info;
  const terminal = [];
  let stored;
  process.env.APP_ENV = process.env.NODE_ENV = "development";
  authModel.findUserByIdentifier = async () => activeUser();
  authModel.createPasswordReset = async (values) => {
    stored = values;
    return new Date();
  };
  console.info = (message) => terminal.push(message);

  try {
    const result = await authService.forgotPassword({
      identifier: "user@example.com",
      type: "email",
    });

    assert.match(result.resetToken, /^[A-Za-z0-9_-]{43}$/);
    assert.match(result.message, /If the account exists/);
    assert.equal(Object.hasOwn(result, "otp"), false);
    assert.equal(terminal.length, 1);
    assert.match(terminal[0], /^\[PayTeam DEVELOPMENT OTP\] \d{6}$/);
    const otp = terminal[0].slice(-6);
    assert.equal(
      stored.tokenHash,
      crypto
        .createHash("sha256")
        .update(result.resetToken)
        .digest("hex"),
    );
    assert.equal(
      stored.otpHash,
      crypto
        .createHmac("sha256", getAuthConfig().secret)
        .update(
          `payteam:password-reset:otp:${result.resetToken}:${otp}`,
        )
        .digest("hex"),
    );
    assert.equal(Object.hasOwn(result, "otp"), false);
    assert.equal(
      terminal.join(" ").includes(result.resetToken),
      false,
    );
  } finally {
    process.env.APP_ENV = process.env.NODE_ENV = previousNodeEnv;
    authModel.findUserByIdentifier = originalFind;
    authModel.createPasswordReset = originalCreate;
    console.info = originalInfo;
  }
});

test("either recovery lookup stays generic for accounts without an eligible verified mobile", async (t) => {
  const previousEnv = process.env.APP_ENV;
  t.after(() => {
    process.env.APP_ENV = process.env.NODE_ENV = previousEnv;
  });
  const configured = t.mock.method(
    recoveryDelivery,
    "isConfigured",
    (channel) => channel === "mobile",
  );
  const deliver = t.mock.method(
    recoveryDelivery,
    "sendPasswordReset",
    async () => {
      assert.fail("ineligible accounts must not receive SMS");
    },
  );
  const create = t.mock.method(authModel, "createPasswordReset", async () => {
    assert.fail("ineligible accounts must not create credentials");
  });
  const find = t.mock.method(
    authModel,
    "findUserByIdentifier",
    async () => null,
  );

  for (const environment of ["development", "production"]) {
    process.env.APP_ENV = process.env.NODE_ENV = environment;
    let message;
    for (const account of [
      null,
      activeUser({ mobile: null }),
      activeUser({ mobile_verified_at: null }),
      activeUser({ status: "blocked" }),
    ]) {
      find.mock.mockImplementation(async () => account);
      for (const [identifier, type] of [
        ["user@example.com", "email"],
        [activeUser().mobile, "mobile"],
      ]) {
        const result = await authService.forgotPassword({ identifier, type });
        assert.deepEqual(find.mock.calls.at(-1).arguments, [identifier, type]);
        assert.match(result.message, /If the account exists/);
        message ??= result.message;
        assert.equal(result.message, message);
        assert.deepEqual(Object.keys(result), ["message", "resetToken"]);
        assert.match(result.resetToken, /^[A-Za-z0-9_-]{43}$/);
      }
    }
  }
  assert.equal(configured.mock.callCount(), 8);
  assert.equal(create.mock.callCount(), 0);
  assert.equal(deliver.mock.callCount(), 0);
});

test("production recovery returns only the browser challenge and never logs the OTP", async () => {
  const previousNodeEnv = process.env.APP_ENV;
  const originalConfigured = recoveryDelivery.isConfigured;
  const originalSend = recoveryDelivery.sendPasswordReset;
  const originalFind = authModel.findUserByIdentifier;
  const originalCreate = authModel.createPasswordReset;
  const originalInfo = console.info;
  const terminal = [];
  let delivered;
  process.env.APP_ENV = process.env.NODE_ENV = "production";
  recoveryDelivery.isConfigured = () => true;
  recoveryDelivery.sendPasswordReset = async (payload) => {
    delivered = payload;
  };
  authModel.findUserByIdentifier = async () => activeUser();
  authModel.createPasswordReset = async () => new Date();
  console.info = (message) => terminal.push(message);

  try {
    const result = await authService.forgotPassword({
      identifier: "user@example.com",
      type: "email",
    });
    assert.match(result.resetToken, /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(Object.keys(result), ["message", "resetToken"]);
    assert.equal(Object.hasOwn(result, "otp"), false);
    assert.deepEqual(terminal, []);
    assert.equal(Object.hasOwn(delivered, "token"), false);
    assert.match(delivered.otp, /^\d{6}$/);
  } finally {
    process.env.APP_ENV = process.env.NODE_ENV = previousNodeEnv;
    recoveryDelivery.isConfigured = originalConfigured;
    recoveryDelivery.sendPasswordReset = originalSend;
    authModel.findUserByIdentifier = originalFind;
    authModel.createPasswordReset = originalCreate;
    console.info = originalInfo;
  }
});

test("production recovery delivery requires secure provider URLs and never logs credentials", async () => {
  const previousNodeEnv = process.env.APP_ENV;
  const previousEndpoint = process.env.AUTH_RECOVERY_EMAIL_URL;
  const previousApiKey = process.env.AUTH_RECOVERY_EMAIL_API_KEY;
  const previousBaseUrl = process.env.AUTH_RECOVERY_BASE_URL;
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  const terminal = [];
  let request;
  process.env.APP_ENV = process.env.NODE_ENV = "production";
  process.env.AUTH_RECOVERY_EMAIL_URL = "https://recovery.example.test/send";
  process.env.AUTH_RECOVERY_EMAIL_API_KEY = "test-provider-key";
  process.env.AUTH_RECOVERY_BASE_URL = "https://app.example.test";
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true };
  };
  console.info = (...args) => terminal.push(args);

  try {
    await recoveryDelivery.sendPasswordReset({
      destination: "user@example.com",
      type: "email",
      token: "test-reset-token",
      otp: "000001",
    });
    assert.equal(request.url, process.env.AUTH_RECOVERY_EMAIL_URL);
    assert.match(request.options.headers.authorization, /^Bearer /);
    assert.match(request.options.body, /test-reset-token/);
    assert.match(request.options.body, /000001/);
    assert.deepEqual(terminal, []);

    process.env.AUTH_RECOVERY_EMAIL_URL = "http://recovery.example.test/send";
    assert.equal(recoveryDelivery.isConfigured("email"), false);
    process.env.APP_ENV = "development";
    await assert.rejects(
      recoveryDelivery.sendPasswordReset({
        type: "email",
        token: "hidden",
        otp: "000001",
      }),
      /delivery is not configured/,
    );
    assert.deepEqual(terminal, []);
  } finally {
    process.env.APP_ENV = process.env.NODE_ENV = previousNodeEnv;
    if (previousEndpoint === undefined)
      delete process.env.AUTH_RECOVERY_EMAIL_URL;
    else process.env.AUTH_RECOVERY_EMAIL_URL = previousEndpoint;
    if (previousApiKey === undefined)
      delete process.env.AUTH_RECOVERY_EMAIL_API_KEY;
    else process.env.AUTH_RECOVERY_EMAIL_API_KEY = previousApiKey;
    if (previousBaseUrl === undefined)
      delete process.env.AUTH_RECOVERY_BASE_URL;
    else process.env.AUTH_RECOVERY_BASE_URL = previousBaseUrl;
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
  }
});

test("MobiRoute recovery accepts only confirmed delivery and returns independent decoys on failure", async (t) => {
  const env = {
    APP_ENV: "test", NODE_ENV: "test",
    MOBIROUTE_API_URL: "https://sms.example.test/domestic/sendsms/bulksms.php",
    MOBIROUTE_USERNAME: "fixture-user", MOBIROUTE_PASSWORD: "fixture-password",
    MOBIROUTE_TYPE: "TEXT", MOBIROUTE_SENDER_ID: "SENDER",
    MOBIROUTE_ENTITY_ID: "entity", MOBIROUTE_TEMPLATE_ID: "shared",
    MOBIROUTE_OTP_TEMPLATE: "Code {{OTP}}",
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const account = activeUser({ mobile: "+919876543210" });
  t.mock.method(authModel, "findUserByIdentifier", async () => account);
  const issue = t.mock.method(authModel, "createPasswordReset", async () => new Date());
  const invalidate = t.mock.method(authModel, "invalidatePasswordReset", async () => {});
  let outcome = "accepted";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.method, "GET");
    assert.equal(url.searchParams.get("mobile"), "919876543210");
    assert.equal(url.searchParams.get("templateId"), "shared");
    assert.match(url.searchParams.get("message"), /^Code \d{6}$/);
    if (outcome === "timeout") throw new DOMException("synthetic timeout", "TimeoutError");
    return new Response(outcome === "accepted" ? "SUCCESS|ref" : "FAILED");
  });
  const request = () => authService.forgotPassword({ identifier: account.mobile, type: "mobile" });
  const accepted = await request();
  assert.deepEqual(Object.keys(accepted), ["message", "resetToken"]);
  assert.equal(crypto.createHash("sha256").update(accepted.resetToken).digest("hex"),
    issue.mock.calls.at(-1).arguments[0].tokenHash);
  assert.equal(invalidate.mock.callCount(), 0);
  for (outcome of ["rejected", "timeout"]) {
    const failed = await request();
    assert.equal(failed.message, accepted.message);
    assert.deepEqual(Object.keys(failed), Object.keys(accepted));
    const realHash = issue.mock.calls.at(-1).arguments[0].tokenHash;
    assert.equal(invalidate.mock.calls.at(-1).arguments[0], realHash);
    assert.notEqual(crypto.createHash("sha256").update(failed.resetToken).digest("hex"), realHash);
    assert.match(failed.resetToken, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(failed.resetToken, accepted.resetToken);
  }
  assert.equal(invalidate.mock.callCount(), 2);
});

test("forgot-password controller returns a no-store challenge in every environment", async (t) => {
  const previousNodeEnv = process.env.APP_ENV;
  t.after(() => { process.env.APP_ENV = process.env.NODE_ENV = previousNodeEnv; });
  t.mock.method(authService, "forgotPassword", async () => ({
    message: "If the account exists, instructions will be sent.",
    resetToken: "A".repeat(43),
  }));
  for (const environment of ["development", "production"]) {
    process.env.APP_ENV = process.env.NODE_ENV = environment;
    const response = {
      set(name, value) { assert.equal(name, "Cache-Control"); assert.equal(value, "no-store"); return this; },
      status(statusCode) { this.statusCode = statusCode; return this; },
      json(body) { this.body = body; return this; },
    };
    await authController.forgotPassword({ validatedBody: {} }, response, error => { throw error; });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.data, { resetToken: "A".repeat(43) });
  }
});

test("recovery routes accept identifier first and require OTP only on verification", async (t) => {
  const token = "A".repeat(43);
  const issue = t.mock.method(authService, "forgotPassword", async (input) => {
    assert.deepEqual(input, { identifier: "user@example.com", type: "email" });
    return { message: "Recovery requested", resetToken: token };
  });
  const verify = t.mock.method(authService, "verifyRecoveryOtp", async (input) => {
    assert.deepEqual(input, { token, otp: "012345" });
    return { message: "Verification code confirmed" };
  });
  t.mock.method(pool, "execute", async (sql) => {
    if (sql.includes("INSERT INTO auth_rate_limits")) return [{ affectedRows: 1 }];
    if (sql.includes("SELECT request_count FROM auth_rate_limits")) return [[{ request_count: 1 }]];
    throw new Error("Unexpected query");
  });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const base = `http://127.0.0.1:${server.address().port}/api/auth`;
    const post = (path, body) => fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const issued = await post("/forgot-password", { identifier: "user@example.com" });
    assert.equal(issued.status, 200);
    assert.equal((await issued.json()).data.resetToken, token);
    assert.equal(issue.mock.callCount(), 1);
    assert.equal(verify.mock.callCount(), 0);
    const missingOtp = await post("/forgot-password/verify-otp", { token });
    assert.equal(missingOtp.status, 400);
    await missingOtp.json();
    assert.equal(verify.mock.callCount(), 0);
    const valid = await post("/forgot-password/verify-otp", { token, otp: "012345" });
    assert.equal(valid.status, 200);
    assert.equal((await valid.json()).success, true);
    assert.equal(verify.mock.callCount(), 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("recovery OTP validation rejects malformed credentials and password fields", () => {
  const token = "A".repeat(43);
  const valid = { token, otp: "012345" };
  for (const body of [valid, { ...valid, otp: "12345" }, { ...valid, token: "short" }, { ...valid, password: "password123" }]) {
    const req = { body };
    let error;
    validateRecoveryOtp(req, {}, (err) => { error = err; });
    if (body === valid) assert.deepEqual(req.validatedBody, valid);
    else assert.equal(error?.code, "VALIDATION_ERROR");
  }
});

test("recovery OTP verification does not consume credentials or permit a stale reset", async (t) => {
  const token = "A".repeat(43);
  const otp = "012345";
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const otpHash = crypto.createHmac("sha256", getAuthConfig().secret)
    .update(`payteam:password-reset:otp:${token}:${otp}`).digest("hex");
  let valid = true;
  const check = t.mock.method(authModel, "checkPasswordResetCredentials", async (input) => {
    assert.equal(input.tokenHash, tokenHash);
    assert.equal(input.attemptBucketHash, crypto.createHash("sha256")
      .update(`payteam:password-reset:otp-attempts:${tokenHash}`).digest("hex"));
    return valid && input.otpHash === otpHash;
  });
  const consume = t.mock.method(authModel, "consumePasswordReset", async () => {
    throw new Error("Verification must not consume or modify credentials");
  });
  await assert.rejects(authService.verifyRecoveryOtp({ token, otp: "999999" }), { code: "INVALID_RESET_CREDENTIALS" });
  await assert.rejects(authService.verifyRecoveryOtp({ token, otp: "1" }), { code: "INVALID_RESET_CREDENTIALS" });
  assert.deepEqual(await authService.verifyRecoveryOtp({ token, otp }), { message: "Verification code confirmed" });
  assert.equal(check.mock.callCount(), 2);
  assert.equal(consume.mock.callCount(), 0);
  valid = false;
  await assert.rejects(authService.resetPassword({ token, otp, password: "new-password" }), { code: "INVALID_RESET_CREDENTIALS" });
  assert.equal(consume.mock.callCount(), 0);
});

test("reset validates before hashing and only one concurrent request consumes a token", async (t) => {
  mockLoginOtp(t);
  const originalCheck = authModel.checkPasswordResetCredentials;
  const originalConsume = authModel.consumePasswordReset;
  const originalFindUser = authModel.findUserByIdentifier;
  const originalSendChanged = recoveryDelivery.sendPasswordChanged;
  const originalConfigured = recoveryDelivery.isConfigured;
  recoveryDelivery.isConfigured = () => false;
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const otp = "123456";
  let used = false;
  let currentPasswordHash = await bcrypt.hash("old-password", 4);
  authModel.findUserByIdentifier = async () =>
    activeUser({ password_hash: currentPasswordHash });
  authModel.checkPasswordResetCredentials = async ({ tokenHash: hash }) =>
    hash === tokenHash;
  authModel.consumePasswordReset = async ({
    tokenHash: hash,
    otpHash,
    passwordHash,
  }) => {
    assert.equal(hash, tokenHash);
    assert.equal(otpHash.length, 64);
    if (used) return null;
    used = true;
    assert.equal(await bcrypt.compare("new-password", passwordHash), true);
    currentPasswordHash = passwordHash;
    return { email: "user@example.com", mobile: "+14155552671" };
  };
  try {
    let hashCalls = 0;
    const originalHash = bcrypt.hash;
    bcrypt.hash = async (...args) => {
      hashCalls += 1;
      return originalHash(...args);
    };
    try {
      const results = await Promise.allSettled([
        authService.resetPassword({ token, otp, password: "new-password" }),
        authService.resetPassword({ token, otp, password: "new-password" }),
      ]);
      assert.equal(
        results.filter((result) => result.status === "fulfilled").length,
        1,
      );
      assert.equal(
        results.filter(
          (result) =>
            result.status === "rejected" &&
            result.reason.code === "INVALID_RESET_CREDENTIALS",
        ).length,
        1,
      );
      assert.equal(hashCalls, 2);
    } finally {
      bcrypt.hash = originalHash;
    }

    const loginResult = await authService.login({
      identifier: "user@example.com",
      type: "email",
      password: "new-password",
    });
    assert.equal(loginResult.otpRequired, true);
    assert.equal(Object.hasOwn(loginResult, "accessToken"), false);
    await assert.rejects(
      authService.login({
        identifier: "user@example.com",
        type: "email",
        password: "old-password",
      }),
      { code: "INVALID_CREDENTIALS" },
    );

    authModel.checkPasswordResetCredentials = async () => false;
    let shouldNotHash = true;
    const oldHash = bcrypt.hash;
    bcrypt.hash = async () => {
      shouldNotHash = false;
      throw new Error("hash should not be called");
    };
    try {
      await assert.rejects(
        authService.resetPassword({ token, otp, password: "new-password" }),
        { code: "INVALID_RESET_CREDENTIALS" },
      );
      assert.equal(shouldNotHash, true);
    } finally {
      bcrypt.hash = oldHash;
    }
  } finally {
    authModel.checkPasswordResetCredentials = originalCheck;
    authModel.consumePasswordReset = originalConsume;
    authModel.findUserByIdentifier = originalFindUser;
    recoveryDelivery.sendPasswordChanged = originalSendChanged;
    recoveryDelivery.isConfigured = originalConfigured;
  }
});

test("expired recovery tokens are rejected before password hashing", async () => {
  const originalCheck = authModel.checkPasswordResetCredentials;
  const originalHash = bcrypt.hash;
  const expiredToken = crypto.randomBytes(32).toString("base64url");
  let hashCalled = false;
  authModel.checkPasswordResetCredentials = async () => false;
  bcrypt.hash = async () => {
    hashCalled = true;
    throw new Error("must not hash an expired token");
  };
  try {
    await assert.rejects(
      authService.resetPassword({
        token: expiredToken,
        otp: "123456",
        password: "new-password",
      }),
      { code: "INVALID_RESET_CREDENTIALS" },
    );
    assert.equal(hashCalled, false);
  } finally {
    authModel.checkPasswordResetCredentials = originalCheck;
    bcrypt.hash = originalHash;
  }
});

test("password-reset OTP failures increment a token-scoped counter and stop at five", async () => {
  const originalGetConnection = pool.getConnection;
  const tokenHash = "a".repeat(64);
  const otpHash = "b".repeat(64);
  const wrongOtpHash = "c".repeat(64);
  const attemptBucketHash = "d".repeat(64);
  let active = true;
  let attempts = 0;
  let commits = 0;
  let releases = 0;

  pool.getConnection = async () => ({
    async beginTransaction() {},
    async execute(sql, params) {
      if (sql.includes("SELECT user_id")) return [[{ user_id: 42 }], []];
      if (sql.includes("FROM users WHERE id = ? FOR UPDATE"))
        return [[activeUser()], []];
      if (sql.includes("SELECT id, user_id, expires_at")) {
        return active && params[0] === tokenHash
          ? [
              [
                {
                  id: 10,
                  user_id: 42,
                  expires_at: new Date(Date.now() + 60000),
                  recovery_channel: "email",
                  destination_hash: resetDestinationHash(activeUser().email),
                  token_version_snapshot: 0,
                },
              ],
              [],
            ]
          : [[], []];
      }
      if (sql.includes("SELECT request_count")) {
        return attempts > 0 ? [[{ request_count: attempts }], []] : [[], []];
      }
      if (sql.includes("SELECT id, token_hash")) {
        return active ? [[{ id: 11, token_hash: otpHash }], []] : [[], []];
      }
      if (sql.startsWith("INSERT INTO auth_rate_limits")) {
        assert.equal(params[0], attemptBucketHash);
        attempts += 1;
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith("UPDATE auth_password_reset_tokens")) {
        active = false;
        return [{ affectedRows: 2 }, []];
      }
      throw new Error(`Unexpected SQL in OTP attempt test: ${sql}`);
    },
    async commit() {
      commits += 1;
    },
    async rollback() {
      throw new Error("Unexpected rollback");
    },
    release() {
      releases += 1;
    },
  });

  try {
    assert.equal(
      await authModel.checkPasswordResetCredentials({
        tokenHash,
        otpHash,
        attemptBucketHash,
      }),
      true,
    );
    for (let attempt = 0; attempt < 5; attempt += 1) {
      assert.equal(
        await authModel.checkPasswordResetCredentials({
          tokenHash,
          otpHash: wrongOtpHash,
          attemptBucketHash,
        }),
        false,
      );
    }
    assert.equal(attempts, 5);
    assert.equal(active, false);
    assert.equal(
      await authModel.checkPasswordResetCredentials({
        tokenHash,
        otpHash,
        attemptBucketHash,
      }),
      false,
    );
    assert.equal(attempts, 5);
    assert.equal(commits, 7);
    assert.equal(releases, 7);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test("password-reset transaction failures roll back and release the connection", async () => {
  const originalGetConnection = pool.getConnection;
  const calls = [];
  pool.getConnection = async () => ({
    async beginTransaction() {
      calls.push("begin");
    },
    async execute(sql) {
      calls.push(sql.startsWith("INSERT") ? "insert" : "execute");
      if (sql.startsWith("INSERT INTO auth_password_reset_tokens")) throw new Error("simulated insert failure");
      if (sql.startsWith("INSERT INTO auth_rate_limits")) return [{ affectedRows: 1 }];
      if (sql.includes("SELECT request_count")) return [[{ request_count: 1 }]];
      if (sql.includes("FROM users WHERE id = ? FOR UPDATE"))
        return [[activeUser()]];
      return [[], []];
    },
    async commit() {
      calls.push("commit");
    },
    async rollback() {
      calls.push("rollback");
    },
    release() {
      calls.push("release");
    },
  });
  try {
    await assert.rejects(
      authModel.createPasswordReset({
        userId: 42,
        channel: "email",
        destination: activeUser().email,
        version: 0,
        tokenHash: "a".repeat(64),
        otpHash: "b".repeat(64),
        ttlMinutes: 15,
        otpTtlMinutes: 5,
      }),
    );
    assert.deepEqual(calls, [
      "begin",
      "execute",
      "insert",
      "execute",
      "execute",
      "insert",
      "rollback",
      "release",
    ]);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test("account recovery issuance budget denies excess requests without invalidating an existing challenge", async (t) => {
  const previousLimit = process.env.AUTH_RECOVERY_IDENTIFIER_LIMIT;
  process.env.AUTH_RECOVERY_IDENTIFIER_LIMIT = "5";
  t.after(() => {
    if (previousLimit === undefined) delete process.env.AUTH_RECOVERY_IDENTIFIER_LIMIT;
    else process.env.AUTH_RECOVERY_IDENTIFIER_LIMIT = previousLimit;
  });
  const buckets = [];
  let commits = 0;
  t.mock.method(pool, "getConnection", async () => ({
    beginTransaction: async () => {},
    execute: async (sql, params) => {
      if (sql.includes("FROM users WHERE id = ? FOR UPDATE")) return [[activeUser()]];
      if (sql.startsWith("INSERT INTO auth_rate_limits")) { buckets.push(params[0]); return [{ affectedRows: 1 }]; }
      if (sql.includes("SELECT request_count")) return [[{ request_count: 6 }]];
      assert.fail("a denied issuance must not invalidate or insert a reset token");
    },
    commit: async () => { commits++; },
    rollback: async () => assert.fail("unexpected rollback"),
    release: () => {},
  }));
  for (const channel of ["email", "mobile"]) {
    assert.equal(await authModel.createPasswordReset({
      userId: activeUser().id, channel, destination: activeUser()[channel], version: activeUser().token_version,
      tokenHash: "a".repeat(64), otpHash: "b".repeat(64), ttlMinutes: 15, otpTtlMinutes: 5,
    }), null);
  }
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0], buckets[1]);
  assert.equal(commits, 2);
});

test("rate limiting blocks excess identifiers and fails closed when storage is unavailable", async () => {
  const counters = new Map();
  const limiter = createRateLimiter({
    incrementCounter: async (hash, window) => {
      const key = `${hash}:${window}`;
      const count = (counters.get(key) || 0) + 1;
      counters.set(key, count);
      return count;
    },
  })("login");
  let blocked = 0;
  let retryAfter;
  const oldError = console.error;
  console.error = () => {};
  try {
    for (let i = 0; i < 11; i += 1) {
      await limiter(
        {
          ip: "127.0.0.1",
          headers: { "x-forwarded-for": "203.0.113.7" },
          body: { identifier: "user@example.com" },
        },
        {
          set(name, value) {
            if (name === "Retry-After") retryAfter = value;
          },
        },
        (error) => {
          if (error?.code === "RATE_LIMITED") blocked += 1;
          else assert.equal(error, undefined);
        },
      );
    }
    assert.equal(blocked, 1);
    assert.match(retryAfter, /^[1-9]\d*$/);
    const hashes = [];
    const recoveryLimiter = createRateLimiter({
      incrementCounter: async (hash) => {
        hashes.push(hash);
        return 1;
      },
    })("forgotPassword");
    for (const identifier of ["9876543210", "+91 98765-43210"]) {
      await recoveryLimiter(
        { ip: "127.0.0.1", body: { identifier } },
        {},
        (error) => {
          assert.equal(error, undefined);
        },
      );
    }
    assert.equal(hashes.length, 4);
    assert.deepEqual(hashes.slice(0, 2), hashes.slice(2));
    const failed = createRateLimiter({
      incrementCounter: async () => {
        throw new Error("db down");
      },
    })("forgotPassword");
    let error;
    await failed({ ip: "127.0.0.1", body: {} }, { set() {} }, (nextError) => {
      error = nextError;
    });
    assert.equal(error.statusCode, 503);
  } finally {
    console.error = oldError;
  }
});

test("shared error middleware does not return or log raw SQL error details", () => {
  const originalError = console.error;
  const logs = [];
  const response = {
    headersSent: false,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  console.error = (...args) => logs.push(args);
  try {
    errorHandler(
      Object.assign(new Error("SQL contained a password secret"), {
        code: "ER_ACCESS_DENIED_ERROR",
        sql: "SELECT * FROM users WHERE password='secret'",
      }),
      {},
      response,
      () => {},
    );
    assert.equal(response.statusCode, 500);
    assert.equal(response.body.message, "Internal server error");
    assert.equal(JSON.stringify(response.body).includes("secret"), false);
    assert.equal(JSON.stringify(logs).includes("secret"), false);
  } finally {
    console.error = originalError;
  }
});

test("self-service password validation requires current, new, matching confirmation and rejects user IDs", () => {
  const run = (body) => {
    const req = { body };
    let error;
    validateChangePassword(req, {}, (nextError) => {
      error = nextError;
    });
    return { req, error };
  };
  assert.equal(run({}).error.code, "VALIDATION_ERROR");
  assert.equal(
    run({
      currentPassword: "old-password",
      newPassword: "new-password",
      confirmPassword: "different-password",
    }).error.code,
    "VALIDATION_ERROR",
  );
  assert.equal(
    run({
      currentPassword: "old-password",
      newPassword: "new-password",
      confirmPassword: "new-password",
      userId: 1,
    }).error.code,
    "VALIDATION_ERROR",
  );
  assert.deepEqual(
    run({
      currentPassword: "old-password",
      newPassword: "new-password",
      confirmPassword: "new-password",
    }).req.validatedBody,
    {
      currentPassword: "old-password",
      newPassword: "new-password",
    },
  );
});

test("self-service password change verifies current password and updates only authenticated account transactionally", async () => {
  const originalGetConnection = authModel.getConnection;
  const originalFindPassword = authModel.findPasswordHashForUpdate;
  const originalUpdatePassword = authModel.updatePasswordHash;
  const previousHash = await bcrypt.hash("correct-current-password", 4);
  const calls = [];
  let updatedHash;
  try {
    authModel.getConnection = async () => ({
      beginTransaction: async () => calls.push("begin"),
      commit: async () => calls.push("commit"),
      rollback: async () => calls.push("rollback"),
      release: () => calls.push("release"),
    });
    authModel.findPasswordHashForUpdate = async (_connection, userId) => {
      assert.equal(userId, "42");
      return { id: 42, password_hash: previousHash };
    };
    authModel.updatePasswordHash = async (
      _connection,
      userId,
      passwordHash,
    ) => {
      assert.equal(userId, "42");
      updatedHash = passwordHash;
      return true;
    };

    await assert.rejects(
      authService.changePassword("42", {
        currentPassword: "wrong-current-password",
        newPassword: "new-password-123",
      }),
      (error) =>
        error.code === "CURRENT_PASSWORD_INVALID" && error.statusCode === 400,
    );
    assert.equal(updatedHash, undefined);
    assert.equal(calls.includes("rollback"), true);
    calls.length = 0;

    const result = await authService.changePassword("42", {
      currentPassword: "correct-current-password",
      newPassword: "new-password-123",
    });
    assert.deepEqual(result, { message: "Password changed successfully" });
    assert.equal(await bcrypt.compare("new-password-123", updatedHash), true);
    assert.equal(
      await bcrypt.compare("correct-current-password", updatedHash),
      false,
    );
    assert.equal(JSON.stringify(result).includes(updatedHash), false);
    assert.deepEqual(calls, ["begin", "commit", "release"]);
  } finally {
    authModel.getConnection = originalGetConnection;
    authModel.findPasswordHashForUpdate = originalFindPassword;
    authModel.updatePasswordHash = originalUpdatePassword;
  }
});

for (const path of ["change-password", "reset-password", "admin-reset"]) {
  test(`mounted ${path} revokes sessions only after a successful password write`, async (t) => {
    const delivery = mockLoginOtp(t);
    // Exercise password/session behavior without real audit persistence.
    t.mock.method(auditMonitor, "run", async () => false);
    const oldPassword = "original-password";
    const newPassword = "replacement-password";
    const passwordHash = await bcrypt.hash(oldPassword, 4);
    const admin = activeUser({ password_hash: passwordHash });
    const customer = activeUser({
      id: "43",
      email: "customer@example.com",
      role_id: 2,
      parent_id: admin.id,
      password_hash: passwordHash,
    });
    const target = path === "reset-password" ? admin : customer;
    const users = new Map([
      [admin.id, admin],
      [customer.id, customer],
    ]);
    const resetToken = "A".repeat(43);
    const resetOtp = "123456";
    const tokenHash = crypto
      .createHash("sha256")
      .update(resetToken)
      .digest("hex");
    const otpHash = crypto
      .createHmac("sha256", getAuthConfig().secret)
      .update(`payteam:password-reset:otp:${resetToken}:${resetOtp}`)
      .digest("hex");

    t.mock.method(pool, "execute", async (sql, params) => {
      if (sql.includes("INSERT INTO auth_rate_limits"))
        return [{ affectedRows: 1 }];
      if (sql.includes("SELECT request_count")) return [[{ request_count: 1 }]];
      if (sql.includes("WHERE u.email = ?")) {
        return [[...users.values()].filter((user) => user.email === params[0])];
      }
      const user = users.get(String(params[0]));
      if (
        sql.includes(
          "SELECT id, role_id, mobile, password_hash, token_version, status",
        )
      )
        return [user ? [{ ...user }] : []];
      assert.match(sql, /token_version = \?/);
      if (user?.status !== "active" || user.token_version !== params[1])
        return [[]];
      return [[{ ...user, is_admin: Number(user.role_id === 1) }]];
    });

    let failCommit = true;
    let rollbacks = 0;
    t.mock.method(pool, "getConnection", async () => {
      let pendingWrite;
      return {
        async beginTransaction() {},
        async execute(sql, params) {
          const user = users.get(String(params[0]));
          if (sql.includes("UPDATE users SET password_hash")) {
            assert.match(sql, /token_version = token_version \+ 1/);
            assert.equal(String(params[1]), target.id);
            pendingWrite = params[0];
            return [{ affectedRows: 1 }];
          }
          if (sql.includes("SELECT user_id")) {
            assert.equal(params[0], tokenHash);
            return [
              [
                {
                  user_id: target.id,
                  email: target.email,
                  mobile: target.mobile,
                },
              ],
            ];
          }
          if (sql.includes("SELECT id, user_id, expires_at")) {
            assert.deepEqual(params, [tokenHash, target.id]);
            return [
              [
                {
                  id: 7,
                  user_id: target.id,
                  recovery_channel: "email",
                  destination_hash: resetDestinationHash(target.email),
                  token_version_snapshot: 0,
                },
              ],
            ];
          }
          if (sql.includes("SELECT id, token_hash"))
            return [[{ id: 8, token_hash: otpHash }]];
          if (sql.includes("SELECT request_count")) return [[]];
          if (sql.includes("UPDATE auth_password_reset_tokens"))
            return [{ affectedRows: 2 }];
          if (sql.includes("INSERT INTO account_security_events")) {
            assert.deepEqual(params.map(String), [
              admin.id,
              customer.id,
              "admin_password_reset",
            ]);
            return [{ affectedRows: 1 }];
          }
          if (sql.includes("WITH RECURSIVE descendants")) {
            assert.deepEqual(params.map(String), [admin.id, customer.id]);
            return [[{ permitted: 1 }]];
          }
          assert.match(sql, /FROM users\s+WHERE id = \?/);
          return [[{ ...user }]];
        },
        async commit() {
          if (!pendingWrite) return;
          if (failCommit)
            throw new Error("simulated password transaction failure");
          target.password_hash = pendingWrite;
          target.token_version++;
        },
        async rollback() {
          assert.ok(pendingWrite, "failure occurs after the password UPDATE");
          pendingWrite = undefined;
          rollbacks++;
        },
        release() {},
      };
    });

    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const base = `http://127.0.0.1:${server.address().port}/api`;
      async function request(route, { bearer, body, headers = {} } = {}) {
        headers = { ...headers };
        if (bearer) headers.authorization = `Bearer ${bearer}`;
        if (body) headers["content-type"] = "application/json";
        const response = await fetch(base + route, {
          headers,
          method: body ? "POST" : "GET",
          body: JSON.stringify(body),
        });
        return {
          status: response.status,
          headers: response.headers,
          body: response.status === 204 ? null : await response.json(),
        };
      }
      async function challenge(user, password) {
        const result = await request("/auth/login", {
          body: { email: user.email, password },
        });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        return { loginToken: result.body.data.loginToken, otp: delivery.otp };
      }
      const verify = (body) => request("/auth/login/verify-otp", { body });
      async function login(user, password) {
        const result = await verify(await challenge(user, password));
        assert.equal(result.status, 200);
        return result.body.data.accessToken;
      }
      const origin = "http://localhost:5173";
      const browserHeaders = { Origin: origin, "X-PayTeam-Browser": "1" };
      async function browserLogin(user, password, previousCookie) {
        const result = await request("/auth/login/verify-otp", {
          body: await challenge(user, password),
          headers: {
            ...browserHeaders,
            ...(previousCookie && { Cookie: previousCookie }),
          },
        });
        assert.equal(result.status, 200);
        assert.equal(result.body.data, null);
        assert.equal(result.headers.get("cache-control"), "no-store");
        const setCookie = result.headers.get("set-cookie");
        assert.match(setCookie, /^payteam_session=[A-Za-z0-9_-]{43};/);
        assert.match(setCookie, /HttpOnly/);
        assert.match(setCookie, /SameSite=Lax/);
        assert.match(setCookie, /Path=\/api/);
        assert.doesNotMatch(setCookie, /Domain=/);
        const Cookie = setCookie.split(";")[0];
        const me = await request("/auth/me", { headers: { Cookie } });
        assert.equal(me.status, 200);
        assert.equal(me.body.data.id, user.id);
        const secret = Cookie.split("=")[1];
        assert.notEqual(me.body.session.tag, secret);
        const hash = crypto.createHash("sha256").update(secret).digest("hex");
        assert.ok(
          [...delivery.sessions.keys()].some((key) => key.endsWith(hash)),
        );
        assert.ok(
          [...delivery.sessions.values()].every(
            (value) => !value.includes(secret),
          ),
        );
        return { Cookie, "X-PayTeam-Session": me.body.session.tag };
      }
      async function checkGuards(bearer, accepted) {
        assert.equal(
          (await request("/auth/me", { bearer })).status,
          accepted ? 200 : 401,
        );
        assert.equal((await request("/users/me", { bearer })).status, 404);
        assert.equal((await request("/users/me")).status, 404);
        const normal = await request("/auth/change-password", {
          bearer,
          body: {},
        });
        assert.equal(normal.status, accepted ? 400 : 401);
        const privileged = await request("/admin/platform-health", { bearer });
        assert.equal(
          privileged.status,
          accepted ? (target === admin ? 200 : 403) : 401,
        );
      }

      const oldToken = await login(target, oldPassword);
      await checkGuards(oldToken, true);
      let browser = await browserLogin(target, oldPassword);
      assert.equal(
        (await request("/admin/platform-health", { headers: browser })).status,
        target === admin ? 200 : 403,
      );
      if (path === "change-password") {
        const preflight = (Origin) =>
          fetch(base + "/auth/logout", {
            method: "OPTIONS",
            headers: { Origin, "Access-Control-Request-Method": "POST" },
          });
        const allowed = await preflight(origin);
        assert.equal(
          allowed.headers.get("access-control-allow-origin"),
          origin,
        );
        assert.equal(
          allowed.headers.get("access-control-allow-credentials"),
          "true",
        );
        const denied = await preflight("http://unapproved.invalid");
        assert.equal(denied.headers.get("access-control-allow-origin"), null);
        assert.equal(
          denied.headers.get("access-control-allow-credentials"),
          null,
        );

        process.env.BROWSER_SESSION_SECURE = "true";
        try {
          const secure = await request("/auth/login/verify-otp", {
            body: await challenge(admin, oldPassword),
            headers: browserHeaders,
          });
          assert.equal(secure.status, 200);
          const header = secure.headers.get("set-cookie");
          assert.match(header, /^__Host-payteam_session=/);
          assert.match(header, /; Path=\/;/);
          assert.match(header, /; Secure(?:;|$)/);
          assert.match(header, /; HttpOnly(?:;|$)/);
          assert.doesNotMatch(header, /Domain=/);
        } finally {
          process.env.BROWSER_SESSION_SECURE = "false";
        }

        const legacy = jwt.sign({}, getAuthConfig().secret, {
          subject: target.id,
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          expiresIn: "1h",
        });
        await checkGuards(legacy, false);
        const activity = (headers) =>
          request("/auth/activity", {
            body: { ageMs: 0 },
            headers: { ...headers, ...browserHeaders },
          });
        assert.equal((await activity(browser)).status, 200);
        const pending = await challenge(target, oldPassword);
        const wrongOtp = await request("/auth/login/verify-otp", {
          body: { ...pending, otp: "000000" },
          headers: browserHeaders,
        });
        assert.equal(wrongOtp.status, 401);
        assert.equal(
          (await request("/auth/me", { headers: browser })).status,
          200,
        );

        const second = await browserLogin(target, oldPassword);
        const post = (headers) =>
          request("/auth/logout", { body: {}, headers });
        const replaced = await request("/auth/me", { headers: browser });
        assert.equal(replaced.status, 401);
        assert.equal(replaced.body.code, "SESSION_REPLACED");
        const oldActivity = await activity(browser);
        assert.equal(oldActivity.status, 401);
        assert.equal(oldActivity.body.code, "SESSION_REPLACED");
        // Simulate a request that passed authentication just before the new login.
        await assert.rejects(
          refreshBrowserActivity({
            get: () => browser.Cookie,
            user: { id: target.id },
            browserSession: { tag: browser["X-PayTeam-Session"] },
            body: { ageMs: 0 },
          }),
          { statusCode: 401, code: "SESSION_REPLACED" },
        );
        assert.equal(
          (await post({ ...browser, ...browserHeaders })).status,
          204,
        );
        assert.equal((await activity(second)).status, 200);

        for (const headers of [
          second,
          { ...second, ...browserHeaders, Origin: "http://unapproved.invalid" },
          { ...second, ...browserHeaders, "Sec-Fetch-Site": "cross-site" },
        ])
          assert.equal((await post(headers)).status, 403);
        const missingTag = await post({
          ...browserHeaders,
          Cookie: second.Cookie,
        });
        assert.equal(missingTag.status, 409);
        assert.equal(missingTag.body.code, "SESSION_CHANGED");
        assert.equal(missingTag.headers.get("set-cookie"), null);
        const wrongTag = await post({
          ...second,
          ...browserHeaders,
          "X-PayTeam-Session": "invalid",
        });
        assert.equal(wrongTag.status, 409);
        assert.equal(wrongTag.body.code, "SESSION_CHANGED");
        assert.equal(wrongTag.headers.get("set-cookie"), null);
        assert.equal(
          (await request("/auth/me", { headers: second })).status,
          200,
        );
        assert.equal(
          (
            await request("/auth/change-password", {
              body: {},
              headers: second,
            })
          ).status,
          403,
        );
        delivery.setLogoutFailure(true);
        const failed = await post({ ...second, ...browserHeaders });
        assert.equal(failed.status, 503);
        assert.equal(failed.body.code, "SERVICE_UNAVAILABLE");
        assert.equal(failed.headers.get("set-cookie"), null);
        assert.equal(
          (await request("/auth/me", { headers: second })).status,
          200,
        );
        delivery.setLogoutFailure(false);
        const loggedOut = await post({ ...second, ...browserHeaders });
        assert.equal(loggedOut.status, 204);
        assert.match(loggedOut.headers.get("set-cookie"), /^payteam_session=;/);
        assert.equal(
          (await request("/auth/me", { headers: second })).status,
          401,
        );
        assert.equal(
          (await request("/auth/me", { headers: browser })).status,
          401,
        );

        const beforeSwitch = await browserLogin(admin, oldPassword);
        const switched = await browserLogin(
          customer,
          oldPassword,
          beforeSwitch.Cookie,
        );
        assert.equal(
          (await request("/auth/me", { headers: beforeSwitch })).status,
          401,
        );
        assert.equal(
          (await request("/admin/platform-health", { headers: switched }))
            .status,
          403,
        );
        assert.equal(
          (
            await request("/auth/me", {
              headers: { ...beforeSwitch, Cookie: switched.Cookie },
            })
          ).status,
          409,
        );
        const switchedHash = crypto
          .createHash("sha256")
          .update(switched.Cookie.split("=")[1])
          .digest("hex");
        const switchedKey = [...delivery.sessions.keys()].find((key) =>
          key.endsWith(switchedHash),
        );
        const expired = {
          ...JSON.parse(delivery.sessions.get(switchedKey)),
          expiresAt: Date.now() - 1,
        };
        delivery.sessions.set(switchedKey, JSON.stringify(expired));
        assert.equal(
          (await request("/auth/me", { headers: switched })).status,
          401,
        );

        const unsupported = await request("/auth/login/verify-otp", {
          body: await challenge(admin, oldPassword),
          headers: { Origin: "http://unapproved.invalid" },
        });
        assert.equal(unsupported.status, 403);
        assert.equal(unsupported.headers.get("set-cookie"), null);
        browser = await browserLogin(target, oldPassword);
      }
      const outstanding = await challenge(target, oldPassword);
      const actorToken =
        path === "admin-reset" ? await login(admin, oldPassword) : oldToken;
      const replacement = { newPassword, confirmPassword: newPassword };
      const write =
        path === "change-password"
          ? () =>
              request("/auth/change-password", {
                bearer: oldToken,
                body: { ...replacement, currentPassword: oldPassword },
              })
          : path === "reset-password"
            ? () =>
                request("/auth/reset-password", {
                  body: {
                    token: resetToken,
                    otp: resetOtp,
                    password: newPassword,
                  },
                })
            : () =>
                request(`/users/${target.id}/reset-password`, {
                  bearer: actorToken,
                  body: replacement,
                });

      assert.equal((await write()).status, path === "admin-reset" ? 500 : 503);
      assert.equal(rollbacks, 1);
      assert.equal(target.token_version, 0);
      assert.equal(target.password_hash, passwordHash);
      await checkGuards(oldToken, true);
      assert.equal(
        (await request("/auth/me", { headers: browser })).status,
        200,
      );

      failCommit = false;
      assert.equal((await write()).status, 200);
      assert.equal(target.token_version, 1);
      await checkGuards(oldToken, false);
      assert.equal(
        (await request("/auth/me", { headers: browser })).status,
        401,
      );
      assert.equal(
        (await request("/admin/platform-health", { headers: browser })).status,
        401,
      );
      assert.equal(
        (
          await request("/auth/change-password", {
            body: {},
            headers: { ...browser, ...browserHeaders },
          })
        ).status,
        401,
      );
      const staleChallenge = await verify(outstanding);
      assert.equal(staleChallenge.status, 401);
      assert.equal(staleChallenge.body.code, "INVALID_LOGIN_OTP");
      await checkGuards(await login(target, newPassword), true);
      await browserLogin(target, newPassword);
      if (path === "admin-reset")
        assert.equal(
          (await request("/auth/me", { bearer: actorToken })).status,
          200,
        );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
}

test("mounted self-service password endpoint rejects unauthenticated requests", async () => {
  const server = app.listen(0);
  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/auth/change-password`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          currentPassword: "old-password",
          newPassword: "new-password",
          confirmPassword: "new-password",
        }),
      },
    );
    const body = await response.json();
    assert.equal(response.status, 401);
    assert.equal(body.code, "UNAUTHORIZED");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

const registration = {
  name: "Test Customer",
  email: " Customer@Example.com ",
  mobile: "9876543210",
  password: "TestPassword@123",
};

test("registration normalizes email and mobile and accepts only the four public fields", () => {
  const result = validate(validateRegister, registration);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.req.validatedBody, {
    ...registration,
    email: "customer@example.com",
    mobile: "+919876543210",
  });
  for (const extra of [
    { role_id: 1 },
    { schemeId: 2 },
    { parentId: 1 },
    { confirmPassword: registration.password },
    { email_verified_at: "2026-01-01" },
  ]) {
    assert.equal(
      validate(validateRegister, { ...registration, ...extra }).error.code,
      "VALIDATION_ERROR",
    );
  }
});

test("registration rejects malformed contact data and invalid passwords", () => {
  for (const fields of [
    { name: " " },
    { email: "9876543210" },
    { mobile: "12345" },
    { mobile: 9876543210 },
    { password: "short" },
    { password: "₹".repeat(25) },
  ]) {
    assert.equal(
      validate(validateRegister, { ...registration, ...fields }).error.code,
      "VALIDATION_ERROR",
    );
  }
});

test("login preserves legacy identifier and accepts an email alias without ambiguous inputs", () => {
  assert.equal(
    validate(validateLogin, { identifier: "9876543210", password: "test" }).req
      .validatedBody.type,
    "mobile",
  );
  assert.deepEqual(
    validate(validateLogin, {
      email: " Customer@Example.com ",
      password: "test",
    }).req.validatedBody,
    { identifier: "customer@example.com", type: "email", password: "test" },
  );
  assert.equal(
    validate(validateLogin, {
      identifier: "admin@example.com",
      email: "other@example.com",
      password: "test",
    }).error.code,
    "VALIDATION_ERROR",
  );
  assert.equal(
    validate(validateLogin, { email: "9876543210", password: "test" }).error
      .code,
    "VALIDATION_ERROR",
  );
});

test("OTP validators enforce opaque token format and six digit strings", () => {
  const token = `42.${"a".repeat(43)}`;
  assert.deepEqual(
    validate(validateLoginOtp, { loginToken: token, otp: "000001" }).req
      .validatedBody,
    { loginToken: token, otp: "000001" },
  );
  assert.ok(
    validate(validateLoginOtp, { loginToken: token, otp: 123456 }).error,
  );
  assert.ok(
    validate(validateLoginOtp, { loginToken: "bad", otp: "123456" }).error,
  );
  assert.ok(
    validate(validateResendLoginOtp, { loginToken: token, userId: 1 }).error,
  );
  assert.equal(
    validate(validateResendLoginOtp, { loginToken: token }).error,
    undefined,
  );
});
