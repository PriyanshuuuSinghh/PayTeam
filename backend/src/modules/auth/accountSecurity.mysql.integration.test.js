import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import mysql from "mysql2/promise";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const mysqlBin = process.env.S06_TEST_MYSQL_BIN;
const fixtureRoot = process.env.S06_TEST_FIXTURE_ROOT;
const backend = fileURLToPath(new URL("../../../", import.meta.url));

test(
  "S06 migrations and account security routes on disposable MySQL",
  {
    skip:
      !mysqlBin || !fixtureRoot
        ? "set S06_TEST_MYSQL_BIN and S06_TEST_FIXTURE_ROOT"
        : false,
    timeout: 120_000,
  },
  async (t) => {
    const data = await mkdtemp(join(fixtureRoot, "s06-mysql-"));
    const executable = join(mysqlBin, "mysqld.exe");
    const initialized = spawnSync(
      executable,
      [
        "--no-defaults",
        "--initialize-insecure",
        "--datadir=" + data,
        "--log-error=" + join(data, "init.err"),
      ],
      { windowsHide: true, encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(
      initialized.status,
      0,
      initialized.error?.message || initialized.stderr,
    );

    const reservation = createServer();
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const port = reservation.address().port;
    await new Promise((done) => reservation.close(done));
    const daemon = spawn(
      executable,
      [
        "--no-defaults",
        "--datadir=" + data,
        "--port=" + port,
        "--bind-address=127.0.0.1",
        "--mysqlx=OFF",
        "--log-error=" + join(data, "mysql.err"),
      ],
      { windowsHide: true, stdio: "ignore" },
    );
    t.after(() => {
      if (daemon.exitCode === null) daemon.kill();
    });

    const options = {
      host: "127.0.0.1",
      port,
      user: "root",
      multipleStatements: true,
      timezone: "Z",
    };
    let db;
    for (let attempt = 0; !db && attempt < 80; attempt++) {
      db = await mysql.createConnection(options).catch(() => null);
      if (!db) await delay(200);
    }
    assert.ok(db, "the disposable MySQL server must start");
    t.after(() => db.end());

    // Use synthetic settings. Never inherit configured provider credentials.
    await import("./setupEnv.js");
    Object.assign(process.env, {
      DB_HOST: options.host,
      DB_PORT: String(port),
      DB_USER: "root",
      DB_PASSWORD: "s06-fixture-password",
      DB_NAME: "payteam_kyc",
      DB_SSL_CA: "",
      AUTH_RECOVERY_IDENTIFIER_LIMIT: "50",
      AUTH_RECOVERY_IP_LIMIT: "100",
    });
    await db.query("ALTER USER USER() IDENTIFIED BY 's06-fixture-password'");
    const migrationDir = join(backend, "database", "migrations");
    const names = (await readdir(migrationDir))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    const s06 = "017_account_security.sql";
    const runSql = async (connection, name) =>
      connection.query(await readFile(join(migrationDir, name), "utf8"));
    await db.query("CREATE DATABASE payteam_kyc");
    const migrated = spawnSync(process.execPath, ["database/migrate.js"], {
      cwd: backend,
      env: process.env,
      windowsHide: true,
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(
      migrated.status,
      0,
      migrated.error?.message || migrated.stderr,
    );
    await db.query("USE payteam_kyc");
    const [[version]] = await db.query("SELECT VERSION() AS version");
    t.diagnostic("Oracle MySQL " + version.version);
    const password = "Initial-fixture-password";
    const hash = await bcrypt.hash(password, 4);
    async function seed(connection) {
      await connection.execute(
        "INSERT INTO users (id, name, email, mobile, role_id, scheme_id, parent_id, password_hash, email_verified_at, mobile_verified_at) VALUES " +
          "(1, 'Admin', 'admin@example.test', '+919999999991', 1, NULL, NULL, ?, NOW(), NOW())," +
          "(2, 'Customer', 'owner@example.test', '+919999999992', 2, 1, 1, ?, NOW(), NOW())," +
          "(3, 'Other', 'other@example.test', '+919999999993', 2, 1, 1, ?, NOW(), NOW())",
        [hash, hash, hash],
      );
    }

    await t.test(
      "fresh and upgrade schemas include S06 and retire pre-S06 reset links",
      async () => {
        await db.query(
          "SELECT actor_user_id, target_user_id, event_type, outcome, created_at FROM account_security_events",
        );
        await db.query("CREATE DATABASE payteam_s06_upgrade");
        const upgrade = await mysql.createConnection({
          ...options,
          password: process.env.DB_PASSWORD,
          database: "payteam_s06_upgrade",
        });
        try {
          for (const name of names.filter((name) => name < s06))
            await runSql(upgrade, name);
          await seed(upgrade);
          await upgrade.execute(
            "INSERT INTO auth_password_reset_tokens (user_id, token_hash, expires_at) VALUES (2, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 HOUR))",
            ["a".repeat(64)],
          );
          await runSql(upgrade, s06);
          const [[legacy]] = await upgrade.query(
            "SELECT used_at, token_version_snapshot, recovery_channel FROM auth_password_reset_tokens",
          );
          assert.ok(legacy.used_at);
          assert.equal(legacy.token_version_snapshot, null);
          assert.equal(legacy.recovery_channel, null);
          const [[verified]] = await upgrade.query(
            "SELECT email_verified_at, mobile_verified_at FROM users WHERE id = 2",
          );
          assert.ok(verified.email_verified_at && verified.mobile_verified_at);
          await upgrade.query("SELECT * FROM account_security_events");
          await runSql(upgrade, "018_login_otp_delivery.sql");
          await runSql(upgrade, "019_admin_account_otp.sql");
          const [[table]] = await upgrade.query(
            "SELECT COUNT(*) AS count FROM admin_account_otp_challenges",
          );
          assert.equal(table.count, 0);
        } finally {
          await upgrade.end();
        }
      },
    );
    await seed(db);

    const { default: pool } = await import("../../config/db.js");
    const { default: authModel } = await import("./auth.model.js");
    const { getAuthConfig, JWT_ISSUER, JWT_AUDIENCE } =
      await import("../../config/auth.js");
    const { default: recoveryDelivery } = await import("./recoveryDelivery.js");
    process.env.APP_ENV = process.env.NODE_ENV = "development";
    process.env.AUTH_BCRYPT_SALT_ROUNDS = "10";
    let delivered;
    let loginOtp;
    const notices = [];
    t.mock.method(recoveryDelivery, "sendPasswordReset", async (value) => {
      delivered = value;
    });
    t.mock.method(recoveryDelivery, "sendContactChanged", async (value) => {
      notices.push({
        ...value,
        committedContact: (await readUser())[value.type],
      });
    });
    t.mock.method(console, "info", (message) => {
      loginOtp = /^\[PayTeam DEVELOPMENT LOGIN OTP\] (\d{6})$/.exec(
        message,
      )?.[1];
    });
    const { default: app } = await import("../../app.js");
    const api = app.listen(0, "127.0.0.1");
    await once(api, "listening");
    t.after(async () => {
      await new Promise((done) => api.close(done));
      await pool.end();
    });
    const origin = "http://127.0.0.1:" + api.address().port + "/api";
    async function request(path, { method = "POST", body, bearer } = {}) {
      const response = await fetch(origin + path, {
        method,
        body: JSON.stringify(body),
        headers: {
          ...(body && { "content-type": "application/json" }),
          ...(bearer && { authorization: "Bearer " + bearer }),
        },
      });
      return { status: response.status, body: await response.json() };
    }
    async function readUser(id = 2) {
      const [[user]] = await db.execute("SELECT * FROM users WHERE id = ?", [
        id,
      ]);
      return user;
    }
    function bearer(user) {
      return jwt.sign({ ver: user.token_version }, getAuthConfig().secret, {
        subject: String(user.id),
        audience: JWT_AUDIENCE,
        issuer: JWT_ISSUER,
        expiresIn: "5m",
      });
    }
    const admin = bearer(await readUser(1));
    const patch = (body, token = admin) =>
      request("/users/2", { method: "PATCH", bearer: token, body });
    let recoveryMessage;
    async function issue(identifier) {
      delivered = undefined;
      const result = await request("/auth/forgot-password", {
        body: { identifier },
      });
      assert.equal(result.status, 200);
      assert.match(result.body.message, /If the account exists/);
      recoveryMessage ??= result.body.message;
      assert.equal(result.body.message, recoveryMessage);
      assert.match(result.body.data.resetToken, /^[A-Za-z0-9_-]{43}$/);
      if (!delivered) return null;
      assert.equal(result.body.data.resetToken, delivered.token);
      assert.equal(delivered.type, "mobile");
      return { token: delivered.token, otp: delivered.otp };
    }
    const consume = (
      credential,
      newPassword = "Replacement-fixture-password",
    ) =>
      request("/auth/reset-password", {
        body: { ...credential, password: newPassword },
      });
    async function rejectReset(credential) {
      const result = await consume(credential);
      assert.equal(result.status, 400);
      assert.equal(result.body.code, "INVALID_RESET_CREDENTIALS");
    }
    async function recoveryRows() {
      const [rows] = await db.query(
        "SELECT * FROM auth_password_reset_tokens WHERE user_id = 2 AND used_at IS NULL ORDER BY id",
      );
      return rows;
    }

    await t.test(
      "normalized no-op and failed privileged updates preserve verification and pending reset",
      async (sub) => {
        const before = await readUser();
        assert.equal(await issue("missing@example.test"), null);
        assert.equal(await issue("9876543210"), null);
        const credential = await issue(before.email);
        assert.ok(credential);
        assert.equal(
          (
            await patch({
              email: " OWNER@example.test ",
              mobile: "09999999992",
            })
          ).status,
          200,
        );
        assert.equal(
          (await patch({ email: "other@example.test" })).status,
          409,
        );
        assert.equal(
          (await patch({ mobile: "9999999994" }, bearer(before))).status,
          403,
        );

        const connect = pool.getConnection.bind(pool);
        sub.mock.method(pool, "getConnection", async () => {
          const conn = await connect();
          const execute = conn.execute.bind(conn);
          return {
            beginTransaction: conn.beginTransaction.bind(conn),
            rollback: conn.rollback.bind(conn),
            release: conn.release.bind(conn),
            async execute(sql, ...params) {
              if (sql.includes("INSERT INTO account_security_events")) {
                // The contact UPDATE and reset invalidation have already run.
                throw new Error("simulated audit write failure");
              }
              return execute(sql, ...params);
            },
          };
        });
        assert.equal(
          (await patch({ email: "rollback@example.test" })).status,
          500,
        );
        const after = await readUser();
        for (const field of [
          "email",
          "mobile",
          "email_verified_at",
          "mobile_verified_at",
          "token_version",
        ]) {
          assert.deepEqual(after[field], before[field]);
        }
        assert.equal((await recoveryRows()).length, 2);
        assert.equal(notices.length, 0);
      },
    );

    await t.test(
      "email and mobile changes clear only the changed channel and revoke login and recovery",
      async () => {
        const before = await readUser();
        const originalBearer = bearer(before);
        const recovery = await issue(before.email);
        const challenge = await request("/auth/login", {
          body: { email: before.email, password },
        });
        const oldOtp = loginOtp;
        assert.equal(challenge.status, 200);
        assert.equal(
          (await patch({ email: "changed@example.test" })).status,
          200,
        );
        const afterEmail = await readUser();
        assert.equal(afterEmail.email_verified_at, null);
        assert.deepEqual(
          afterEmail.mobile_verified_at,
          before.mobile_verified_at,
        );
        assert.deepEqual(notices[0], {
          type: "email",
          destination: before.email,
          committedContact: afterEmail.email,
        });
        await rejectReset(recovery);
        assert.equal(
          (await request("/auth/me", { method: "GET", bearer: originalBearer }))
            .status,
          401,
        );
        assert.equal(
          (
            await request("/auth/login/verify-otp", {
              body: { loginToken: challenge.body.data.loginToken, otp: oldOtp },
            })
          ).status,
          401,
        );

        const mobileRecovery = await issue(afterEmail.email);
        assert.ok(mobileRecovery);
        // This timestamp is test fixture evidence, not an application verification path.
        await db.query(
          "UPDATE users SET email_verified_at = NOW() WHERE id = 2",
        );
        assert.equal((await patch({ mobile: "9999999994" })).status, 200);
        const afterMobile = await readUser();
        assert.ok(afterMobile.email_verified_at);
        assert.equal(afterMobile.mobile_verified_at, null);
        await rejectReset(mobileRecovery);
        assert.equal(await issue(afterMobile.email), null);
        assert.equal(await issue(afterMobile.mobile), null);
        assert.deepEqual(await recoveryRows(), []);
        assert.deepEqual(notices[1], {
          type: "mobile",
          destination: before.mobile,
          committedContact: afterMobile.mobile,
        });
        // Establish verified-mobile fixture state for the remaining recovery cases.
        await db.query(
          "UPDATE users SET mobile_verified_at = NOW() WHERE id = 2",
        );
      },
    );

    await t.test(
      "recovery rejects disabled, expired, moved, stale-version and reused credentials",
      async () => {
        let user = await readUser();
        let credential = await issue(user.email);
        assert.ok(credential);
        await db.query("UPDATE users SET status = 'blocked' WHERE id = 2");
        assert.equal(await issue(user.email), null);
        await rejectReset(credential);
        await db.query("UPDATE users SET status = 'active' WHERE id = 2");
        await db.query(
          "UPDATE auth_password_reset_tokens SET expires_at = UTC_TIMESTAMP() WHERE user_id = 2 AND recovery_channel IS NOT NULL",
        );
        await rejectReset(credential);

        credential = await issue(user.email);
        await db.query(
          "UPDATE users SET token_version = token_version + 1 WHERE id = 2",
        );
        await rejectReset(credential);
        credential = await issue(user.email);
        // Simulate lost verification without changing the number, version or token.
        await db.query(
          "UPDATE users SET mobile_verified_at = NULL WHERE id = 2",
        );
        await rejectReset(credential);
        await db.query(
          "UPDATE users SET mobile_verified_at = NOW() WHERE id = 2",
        );
        credential = await issue(user.email);
        // Simulate external account drift without changing the version or marking used.
        await db.query(
          "UPDATE users SET mobile = '+919999999996' WHERE id = 2",
        );
        await rejectReset(credential);
        user = await readUser();
        credential = await issue(user.mobile.slice(3));
        assert.equal(delivered.destination, user.mobile);
        const results = await Promise.all([
          consume(credential),
          consume(credential),
        ]);
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
        assert.deepEqual(await recoveryRows(), []);
      },
    );

    await t.test(
      "existing email-channel resets require the original verified email and remain single-use",
      async () => {
        const user = await readUser();
        assert.ok(user.email_verified_at && user.mobile_verified_at);
        const token = randomBytes(32).toString("base64url");
        const otp = "123456";
        const expiresAt = await authModel.createPasswordReset({
          userId: user.id,
          channel: "email",
          destination: user.email,
          version: user.token_version,
          tokenHash: createHash("sha256").update(token).digest("hex"),
          otpHash: createHmac("sha256", getAuthConfig().secret)
            .update(`payteam:password-reset:otp:${token}:${otp}`)
            .digest("hex"),
          ttlMinutes: 15,
          otpTtlMinutes: 5,
        });
        assert.ok(expiresAt);
        try {
          await db.query(
            "UPDATE users SET email_verified_at = NULL WHERE id = 2",
          );
          await rejectReset({ token, otp });
          await db.execute(
            "UPDATE users SET email = ?, email_verified_at = ? WHERE id = 2",
            ["legacy-drift@example.test", user.email_verified_at],
          );
          await rejectReset({ token, otp });
          await db.execute(
            "UPDATE users SET email = ?, mobile_verified_at = NULL WHERE id = 2",
            [user.email],
          );
          assert.equal((await consume({ token, otp })).status, 200);
          await rejectReset({ token, otp });
        } finally {
          await db.execute(
            "UPDATE users SET email = ?, email_verified_at = ?, mobile_verified_at = ? WHERE id = 2",
            [user.email, user.email_verified_at, user.mobile_verified_at],
          );
        }
      },
    );

    await t.test(
      "admin reset and authenticated password change revoke recovery and keep S01",
      async () => {
        let user = await readUser();
        const old = bearer(user);
        const resetByAdmin = (token) =>
          request("/users/2/reset-password", {
            bearer: token,
            body: { newPassword: password, confirmPassword: password },
          });
        let pending = await issue(user.email);
        assert.equal((await resetByAdmin(old)).status, 403);
        assert.equal((await resetByAdmin(admin)).status, 200);
        await rejectReset(pending);
        assert.equal(
          (await request("/auth/me", { method: "GET", bearer: old })).status,
          401,
        );
        user = await readUser();
        pending = await issue(user.email);
        const nextPassword = "Changed-fixture-password";
        assert.equal(
          (
            await request("/auth/change-password", {
              bearer: bearer(user),
              body: {
                currentPassword: password,
                newPassword: nextPassword,
                confirmPassword: nextPassword,
              },
            })
          ).status,
          200,
        );
        await rejectReset(pending);
        assert.equal(
          (await request("/auth/me", { method: "GET", bearer: bearer(user) }))
            .status,
          401,
        );
        const [events] = await db.query(
          "SELECT actor_user_id, target_user_id, event_type, outcome, created_at FROM account_security_events ORDER BY id",
        );
        assert.deepEqual(
          events.map(({ created_at, ...event }) => {
            assert.ok(created_at instanceof Date);
            return Object.values(event);
          }),
          [
            [1, 2, "contacts_changed", "succeeded"],
            [1, 2, "contacts_changed", "succeeded"],
            [1, 2, "admin_password_reset", "succeeded"],
          ],
        );
        await assert.rejects(
          db.query(
            "UPDATE account_security_events SET target_user_id = 3 WHERE id = 1",
          ),
          /append-only/,
        );
        await assert.rejects(
          db.query("DELETE FROM account_security_events WHERE id = 1"),
          /append-only/,
        );
      },
    );

    await t.test(
      "a contact commit between reset precheck and password write defeats the stale credential",
      async (sub) => {
        const user = await readUser();
        const credential = await issue(user.email);
        assert.ok(credential);
        const hashGate = Promise.withResolvers();
        const hashing = Promise.withResolvers();
        const contactCommit = Promise.withResolvers();
        const contactReady = Promise.withResolvers();
        const resetLockStarted = Promise.withResolvers();
        const originalHash = bcrypt.hash;
        const originalGetConnection = pool.getConnection.bind(pool);
        let observeResetLock = false;
        sub.mock.method(bcrypt, "hash", async (...args) => {
          hashing.resolve();
          await hashGate.promise;
          return originalHash(...args);
        });
        sub.mock.method(pool, "getConnection", async () => {
          const conn = await originalGetConnection();
          const execute = conn.execute.bind(conn);
          const commit = conn.commit.bind(conn);
          let contact = false;
          return {
            beginTransaction: conn.beginTransaction.bind(conn),
            rollback: conn.rollback.bind(conn),
            release: conn.release.bind(conn),
            async execute(sql, ...params) {
              if (sql.includes("INSERT INTO account_security_events"))
                contact = true;
              if (
                observeResetLock &&
                sql.includes("status, token_version, email") &&
                sql.includes("FOR UPDATE")
              ) {
                resetLockStarted.resolve();
              }
              return execute(sql, ...params);
            },
            async commit() {
              if (contact) {
                contactReady.resolve();
                await contactCommit.promise;
              }
              return commit();
            },
          };
        });
        const reset = consume(credential);
        let update;
        try {
          await hashing.promise;
          update = patch({ email: "raced@example.test" });
          await contactReady.promise;
          observeResetLock = true;
          hashGate.resolve();
          await resetLockStarted.promise;
          // A different connection still sees the old data while the write is held.
          assert.equal((await readUser()).email, user.email);
          contactCommit.resolve();
          assert.equal((await update).status, 200);
          assert.equal((await reset).status, 400);
          assert.equal((await readUser()).password_hash, user.password_hash);
        } finally {
          hashGate.resolve();
          contactCommit.resolve();
          await Promise.allSettled([reset, update]);
        }
      },
    );

    await t.test(
      "admin profile and password OTPs verify through mounted routes with mocked SMS and atomic MySQL writes",
      async (sub) => {
        const settings = {
          MOBIROUTE_API_URL:
            "https://sms.example.test/domestic/sendsms/bulksms.php",
          MOBIROUTE_USERNAME: "fixture",
          MOBIROUTE_PASSWORD: "fixture",
          MOBIROUTE_TYPE: "TEXT",
          MOBIROUTE_SENDER_ID: "SENDER",
          MOBIROUTE_ENTITY_ID: "entity",
          MOBIROUTE_ADMIN_PROFILE_TEMPLATE_ID: "profile-test",
          MOBIROUTE_ADMIN_PROFILE_OTP_TEMPLATE: "Profile {{OTP}}",
          MOBIROUTE_ADMIN_PASSWORD_TEMPLATE_ID: "password-test",
          MOBIROUTE_ADMIN_PASSWORD_OTP_TEMPLATE: "Password {{OTP}}",
        };
        Object.assign(process.env, settings);
        sub.after(() => {
          for (const key of Object.keys(settings)) delete process.env[key];
        });
        const localFetch = globalThis.fetch;
        const sent = [];
        let outcome = "accept";
        sub.mock.method(globalThis, "fetch", async (url, options) => {
          const parsed = new URL(url);
          if (parsed.origin === new URL(origin).origin)
            return localFetch(url, options);
          assert.equal(parsed.hostname, "sms.example.test");
          const text = parsed.searchParams.get("message");
          assert.match(text, /^(Profile|Password) \d{6}$/);
          sent.push({
            template: parsed.searchParams.get("templateId"),
            mobile: parsed.searchParams.get("mobile"),
            code: text.slice(-6),
          });
          if (outcome === "timeout")
            throw new DOMException("fixture timeout", "TimeoutError");
          return new Response(
            outcome === "accept" ? "SUCCESS|fixture-reference" : "REJECTED",
          );
        });

        let token = admin;
        const post = (purpose, action, body, caller = token) =>
          request("/auth/admin-account/" + purpose + "/" + action, {
            bearer: caller,
            body,
          });
        const issueOtp = (purpose, changes) =>
          post(purpose, "request", { changes });
        const confirm = (purpose, challengeId, otp, changes) =>
          post(purpose, "verify", { challengeId, otp, changes });
        const unlock = (purpose) =>
          db.execute(
            "UPDATE admin_account_otp_challenges SET attempted_at = TIMESTAMPADD(SECOND, -35, UTC_TIMESTAMP(3)) WHERE user_id = 1 AND purpose = ?",
            [purpose],
          );
        const profileChange = { name: "Updated Admin", mobile: "9999999995" };
        const passwordChange = {
          currentPassword: password,
          newPassword: "Verified-fixture-password",
          confirmPassword: "Verified-fixture-password",
        };
        assert.equal(
          (
            await post(
              "profile",
              "request",
              { changes: profileChange },
              bearer(await readUser(2)),
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await request("/users/1", {
              method: "PATCH",
              bearer: token,
              body: profileChange,
            })
          ).body.code,
          "ADMIN_OTP_REQUIRED",
        );
        assert.equal(
          (
            await request("/auth/change-password", {
              bearer: token,
              body: passwordChange,
            })
          ).body.code,
          "ADMIN_OTP_REQUIRED",
        );
        assert.equal((await issueOtp("profile", { role_id: 2 })).status, 400);
        assert.equal(
          (await issueOtp("profile", { mobile: "9999999993" })).body.code,
          "DUPLICATE_ENTRY",
        );
        assert.equal(
          (
            await issueOtp("password", {
              ...passwordChange,
              currentPassword: "wrong",
            })
          ).body.code,
          "CURRENT_PASSWORD_INVALID",
        );
        assert.equal(
          (
            await issueOtp("password", {
              ...passwordChange,
              confirmPassword: "different",
            })
          ).status,
          400,
        );
        await db.query(
          "UPDATE users SET mobile = 'not-registered' WHERE id = 1",
        );
        assert.equal(
          (await issueOtp("profile", profileChange)).body.code,
          "ADMIN_MOBILE_REQUIRED",
        );
        await db.query(
          "UPDATE users SET mobile = '+919999999991' WHERE id = 1",
        );
        assert.equal(sent.length, 0);

        outcome = "rejected";
        assert.equal((await issueOtp("profile", profileChange)).status, 503);
        assert.equal((await readUser(1)).name, "Admin");
        await unlock("profile");
        outcome = "accept";
        const issued = await issueOtp("profile", profileChange);
        assert.equal(issued.status, 200);
        assert.deepEqual(Object.keys(issued.body.data).sort(), [
          "challengeId",
          "expiresIn",
          "maskedMobile",
          "resendAfter",
        ]);
        assert.equal(issued.body.data.maskedMobile, "••••••9991");
        assert.equal(sent.at(-1).mobile, "919999999991");
        assert.equal(sent.at(-1).template, "profile-test");
        const profileId = issued.body.data.challengeId;
        const initialCode = sent.at(-1).code;
        assert.equal(
          (await post("profile", "resend", { challengeId: profileId })).status,
          429,
        );

        await unlock("profile");
        outcome = "timeout";
        assert.equal(
          (await post("profile", "resend", { challengeId: profileId })).status,
          503,
        );
        assert.equal(
          (await confirm("profile", profileId, sent.at(-1).code, profileChange))
            .status,
          400,
        );
        assert.equal((await readUser(1)).name, "Admin");
        outcome = "accept";
        for (let i = 0; i < 2; i++) {
          await unlock("profile");
          assert.equal(
            (await post("profile", "resend", { challengeId: profileId }))
              .status,
            200,
          );
        }
        const profileCode = sent.at(-1).code;
        const incorrect = profileCode === "000000" ? "000001" : "000000";
        await unlock("profile");
        assert.equal(
          (await post("profile", "resend", { challengeId: profileId })).status,
          429,
        );
        assert.equal(
          (await confirm("profile", profileId, incorrect, profileChange))
            .status,
          400,
        );
        assert.equal(
          (
            await confirm("profile", profileId, profileCode, {
              ...profileChange,
              name: "Wrong Change",
            })
          ).status,
          400,
        );

        const passwordIssued = await issueOtp("password", passwordChange);
        assert.equal(passwordIssued.status, 200);
        const passwordId = passwordIssued.body.data.challengeId;
        const passwordCode = sent.at(-1).code;
        assert.equal(sent.at(-1).template, "password-test");
        assert.equal(
          (await confirm("profile", passwordId, passwordCode, profileChange))
            .status,
          400,
        );
        assert.equal(
          (await confirm("password", profileId, initialCode, passwordChange))
            .status,
          400,
        );

        const pair = await Promise.all([
          confirm("profile", profileId, profileCode, profileChange),
          confirm("profile", profileId, profileCode, profileChange),
        ]);
        assert.deepEqual(pair.map((item) => item.status).sort(), [200, 401]);
        token = bearer(await readUser(1));
        assert.equal((await readUser(1)).mobile, "+919999999995");
        assert.equal((await readUser(1)).mobile_verified_at, null);
        assert.equal((await readUser(1)).name, "Updated Admin");
        assert.equal(
          (await confirm("profile", profileId, profileCode, profileChange))
            .status,
          400,
        );
        assert.equal(
          (await confirm("password", passwordId, passwordCode, passwordChange))
            .status,
          400,
        );

        // Reset only disposable rate counters before exercising the independent attempt budget.
        await db.query("DELETE FROM auth_rate_limits");
        await unlock("password");
        const expiring = await issueOtp("password", passwordChange);
        assert.equal(expiring.status, 200);
        await db.query(
          "UPDATE admin_account_otp_challenges SET expires_at = UTC_TIMESTAMP(3) WHERE user_id = 1 AND purpose = 'password'",
        );
        assert.equal(
          (
            await confirm(
              "password",
              expiring.body.data.challengeId,
              sent.at(-1).code,
              passwordChange,
            )
          ).status,
          400,
        );
        await unlock("password");
        const lockout = await issueOtp("password", passwordChange);
        assert.equal(lockout.status, 200);
        const liveCode = sent.at(-1).code;
        for (let i = 0; i < 5; i++) {
          assert.equal(
            (
              await confirm(
                "password",
                lockout.body.data.challengeId,
                liveCode === "000000" ? "000001" : "000000",
                passwordChange,
              )
            ).status,
            400,
          );
        }
        assert.equal(
          (
            await confirm(
              "password",
              lockout.body.data.challengeId,
              liveCode,
              passwordChange,
            )
          ).status,
          400,
        );
        assert.ok(
          await bcrypt.compare(password, (await readUser(1)).password_hash),
        );
        await unlock("password");
        const final = await issueOtp("password", passwordChange);
        assert.equal(final.status, 200);
        assert.equal(sent.at(-1).mobile, "919999999995");
        assert.deepEqual(
          (
            await confirm(
              "password",
              final.body.data.challengeId,
              sent.at(-1).code,
              passwordChange,
            )
          ).body.data,
          { sessionsRevoked: true },
        );
        assert.equal(
          (await request("/auth/me", { method: "GET", bearer: token })).status,
          401,
        );
        assert.ok(
          await bcrypt.compare(
            passwordChange.newPassword,
            (await readUser(1)).password_hash,
          ),
        );
        token = bearer(await readUser(1));
        assert.equal(
          (
            await confirm(
              "password",
              final.body.data.challengeId,
              sent.at(-1).code,
              passwordChange,
            )
          ).status,
          400,
        );
      },
    );
  },
);
