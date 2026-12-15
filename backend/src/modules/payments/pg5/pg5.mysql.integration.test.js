import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// Explicitly opt in to an isolated hosted fixture. Read only DB settings from
// backend/.env; do not load application credentials into the environment.
// The standard unit-test bootstrap strips both opt-in flags.
const enabled =
  process.env.PAYTEAM_SILVER_PG5_MYSQL_TEST === "1" &&
  process.env.PAYTEAM_SILVER_PG5_HOSTED_FIXTURE === "1";
const GATEWAY = "SILVER_PG_5";
const migrationDir = new URL(
  "../../../../database/migrations/",
  import.meta.url,
);

test(
  "Silver PG 5 on isolated MySQL 8.4 with actual migrations and settlement",
  {
    skip: enabled
      ? false
      : "opt-in isolated hosted fixture: set both PG5 test flags",
    timeout: 300000,
  },
  async (t) => {
    assert.equal(process.env.APP_ENV, "test", "Set APP_ENV=test explicitly");
    assert.equal(process.env.NODE_ENV, "test", "Set NODE_ENV=test explicitly");
    const { default: dotenv } = await import("dotenv");
    const backendRoot = fileURLToPath(new URL("../../../../", import.meta.url));
    const settings = dotenv.parse(await readFile(resolve(backendRoot, ".env")));
    // Use the existing Aiven connection settings, not any inherited Docker env.
    // No connection is made to the application schema itself.
    assert.equal(
      settings.DB_NAME,
      "payteam_kyc",
      "Expected PayTeam source connection settings",
    );
    assert.ok(
      settings.DB_HOST &&
        !["localhost", "127.0.0.1", "::1"].includes(settings.DB_HOST),
      "Hosted database host required",
    );
    const port = Number(settings.DB_PORT);
    assert.ok(
      Number.isInteger(port) && port >= 1 && port <= 65535,
      "Valid DB_PORT required",
    );
    assert.ok(
      settings.DB_USER && settings.DB_PASSWORD && settings.DB_SSL_CA,
      "DB_USER, DB_PASSWORD and DB_SSL_CA are required",
    );
    const caPath = resolve(backendRoot, settings.DB_SSL_CA);
    const ca = await readFile(caPath);
    assert.ok(ca.length, "Trusted provider CA is required");
    const password = settings.DB_PASSWORD;
    const schema = `payteam_pg5_test_${randomUUID().replaceAll("-", "")}`;
    assert.match(schema, /^payteam_pg5_test_[0-9a-f]{32}$/);
    const options = {
      host: settings.DB_HOST,
      port,
      user: settings.DB_USER,
      password,
      ssl: { ca, rejectUnauthorized: true, verifyIdentity: true },
      timezone: "Z",
      connectTimeout: 10000,
      supportBigNumbers: true,
      bigNumberStrings: true,
    };
    const mysql = (await import("mysql2/promise")).default;
    let setup,
      db,
      defaultPool,
      created = false,
      gatewayEnabled = false;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error("Live HTTP is forbidden during PG5 fixture tests");
    };
    t.after(async () => {
      globalThis.fetch = originalFetch;
      try {
        if (db) {
          try {
            if (gatewayEnabled)
              await db.execute(
                "UPDATE payment_gateway_configs SET enabled = 0, callback_auth_confirmed = 0 WHERE gateway_code = ?",
                [GATEWAY],
              );
          } finally {
            await db.end();
          }
        }
      } finally {
        try {
          if (defaultPool) await defaultPool.end();
        } finally {
          if (setup) await setup.end();
          if (created)
            t.diagnostic(
              `Retained isolated fixture for review: ${schema}. No database was dropped.`,
            );
        }
      }
    });
    try {
      setup = await mysql.createConnection({
        ...options,
        multipleStatements: true,
      });
    } catch (error) {
      throw new Error(
        `Hosted fixture connection failed (${error.code || error.name})`,
      );
    }
    const [[server]] = await setup.query(
      "SELECT DATABASE() AS db, VERSION() AS version, @@version_comment AS comment",
    );
    assert.equal(
      server.db,
      null,
      "Initial connection must not select any database",
    );
    assert.match(server.version, /^8\.4\./, "Oracle MySQL 8.4 is required");
    assert.doesNotMatch(`${server.version} ${server.comment}`, /mariadb/i);
    const [[tls]] = await setup.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
    assert.ok(tls?.Value, "Remote fixture connection must use TLS");
    await setup.query(`CREATE DATABASE \`${schema}\``);
    created = true;
    t.diagnostic(`Created isolated fixture: ${schema}`);
    await setup.query(`USE \`${schema}\``);
    await setup.query("SET time_zone = '+00:00'");
    const [[selected]] = await setup.query("SELECT DATABASE() AS name");
    assert.equal(selected.name, schema);
    const names = (await readdir(migrationDir))
      .filter((name) => /^\d+_[a-z0-9_]+\.sql$/.test(name))
      .sort();
    const expectedNumbers = Array.from({ length: 38 }, (_, i) =>
      String(i + 1).padStart(3, "0"),
    );
    expectedNumbers.splice(14, 0, "014"); // Historical duplicate approved by the migration runner.
    assert.deepEqual(
      names.map((name) => name.slice(0, 3)),
      expectedNumbers,
      "Review fixture for new migrations before running",
    );
    for (const name of names) {
      const sql = (await readFile(new URL(name, migrationDir), "utf8")).replace(
        /\r\n/g,
        "\n",
      );
      // Migration files must operate on the selected random schema, never switch databases.
      assert.doesNotMatch(
        sql,
        /^\s*(?:USE\s+|(?:CREATE|DROP|ALTER)\s+(?:DATABASE|SCHEMA)\b)/im,
        `Unsafe fixture migration: ${name}`,
      );
      assert.doesNotMatch(
        sql,
        /`?payteam_kyc`?\s*\./i,
        `Unexpected schema-qualified statement: ${name}`,
      );
      if (name.startsWith("011_")) {
        await assert.rejects(
          setup.execute(
            "UPDATE payment_gateway_configs SET endpoint_suffix = 'nixa-silver-5' WHERE gateway_code = ?",
            [GATEWAY],
          ),
          { code: "ER_CHECK_CONSTRAINT_VIOLATED" },
        );
      }
      try {
        await setup.query(sql);
      } catch (error) {
        throw new Error(
          `Fixture migration ${name} failed (${error.code || error.name})`,
        );
      }
    }
    const [[gateway]] = await setup.execute(
      "SELECT endpoint_suffix, enabled, callback_auth_confirmed FROM payment_gateway_configs WHERE gateway_code = ?",
      [GATEWAY],
    );
    assert.deepEqual(gateway, {
      endpoint_suffix: "nixa-silver-5",
      enabled: 0,
      callback_auth_confirmed: 0,
    });
    await assert.rejects(
      setup.execute(
        "UPDATE payment_gateway_configs SET endpoint_suffix = 'wrong-endpoint' WHERE gateway_code = ?",
        [GATEWAY],
      ),
      { code: "ER_CHECK_CONSTRAINT_VIOLATED" },
    );
    t.diagnostic(
      "All fixture migrations applied; PG5 endpoint constraint enforced and gateway disabled by default.",
    );

    // Only the disposable database has the provider enabled, and fetch is mocked below.
    for (const key of Object.keys(process.env))
      if (/^(?:DB_|NIXASOFT_)/i.test(key)) delete process.env[key];
    Object.assign(process.env, {
      DB_HOST: options.host,
      DB_PORT: String(options.port),
      DB_NAME: schema,
      DB_USER: options.user,
      DB_PASSWORD: password,
      DB_SSL_CA: caPath,
      NIXASOFT_SILVER_PG_5_ENABLED: "true",
      NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-pg5-fixture-token",
      NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "PG5_FIXTURE_ONLY",
      NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
      NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/return",
    });
    defaultPool = (await import("../../../config/db.js")).default;
    const { createSilverPg5Repository } =
      await import("../shared/payin.repository.js");
    const { createSilverPg5Service } =
      await import("../shared/payinLifecycle.service.js");
    const { createSilverPg5Provider } = await import("./pg5.provider.js");
    db = mysql.createPool({ ...options, database: schema, connectionLimit: 6 });
    const [[poolSchema]] = await db.query("SELECT DATABASE() AS name");
    assert.equal(
      poolSchema.name,
      schema,
      "Pool must use only the isolated fixture",
    );
    const repository = createSilverPg5Repository(db);
    const calculator = repository;

    await db.execute(
      "UPDATE payment_gateway_configs SET enabled = 1, callback_auth_confirmed = 1 WHERE gateway_code = ?",
      [GATEWAY],
    );
    gatewayEnabled = true;
    const [admin] = await db.execute(
      "INSERT INTO users (name,email,mobile,role_id,password_hash) VALUES ('Fixture Admin','admin@fixture.invalid','+910000000001',1,'synthetic-not-a-password')",
    );
    const actor = String(admin.insertId);
    const [version] = await db.execute(
      "INSERT INTO scheme_versions (scheme_id,version_number,created_by) VALUES (1,1,?)",
      [actor],
    );
    const versionId = String(version.insertId);
    // Activate only in the disposable fixture; never in the shared database.
    await db.execute("UPDATE services SET status = 1 WHERE code = 'Silver 5'");
    await db.execute(
      "UPDATE operators SET status = 1 WHERE code = 'PG5_CHECKOUT'",
    );
    await db.execute(
      "UPDATE service_operators m JOIN services s ON s.id=m.service_id JOIN operators o ON o.id=m.operator_id SET m.status=1 WHERE s.code='Silver 5' AND o.code='PG5_CHECKOUT'",
    );
    await db.execute(
      "INSERT INTO scheme_services (scheme_version_id,service_id,status) SELECT ?,id,1 FROM services WHERE code = 'Silver 5'",
      [versionId],
    );
    await db.execute(
      `INSERT INTO scheme_operator_pricing
    (scheme_version_id, service_id, operator_id, charge, cashback, commission, instant_charge, coins_multiplier)
    SELECT ?, s.id, o.id, ?, ?, ?, NULL, '0.5000' FROM services s JOIN operators o ON o.code='PG5_CHECKOUT' WHERE s.code='Silver 5'`,
      [
        versionId,
        JSON.stringify({ type: "flat", value: "8.00" }),
        JSON.stringify({ type: "disabled" }),
        JSON.stringify({ type: "percentage", value: "2.00" }),
      ],
    );
    await db.execute(
      "UPDATE scheme_versions SET status = 'published', published_by = ?, published_at = UTC_TIMESTAMP() WHERE id = ?",
      [actor, versionId],
    );
    let serial = 1;
    async function customer(approved = true) {
      serial++;
      const [result] = await db.execute(
        "INSERT INTO users (name,email,mobile,role_id,scheme_id,password_hash) VALUES (?,?,?,2,1,'synthetic-not-a-password')",
        [
          `Fixture ${serial}`,
          `customer${serial}@fixture.invalid`,
          `+91${String(serial).padStart(10, "0")}`,
        ],
      );
      const id = String(result.insertId);
      await db.execute("INSERT INTO user_wallets (user_id) VALUES (?)", [id]);
      await db.execute(
        "INSERT INTO kyc_cases (user_id,status,current_step,steps_completed) VALUES (?,?,?,?)",
        [
          id,
          approved ? "approved" : "pending",
          approved ? 7 : 1,
          approved ? 7 : 0,
        ],
      );
      return id;
    }

    const orders = new Map();
    let initiations = 0,
      checks = 0;
    const provider = createSilverPg5Provider({
      fetchImpl: async (url, options) => {
        const body = JSON.parse(options.body);
        assert.equal(options.headers.apiToken, "synthetic-pg5-fixture-token");
        if (url === "https://api.nixasoft.in/api/service/payin/nixa-silver-5") {
          initiations++;
          assert.equal(body.amount, "100.00");
          assert.ok(body.emailId.endsWith("@fixture.invalid"));
          assert.equal(
            orders.has(body.requestId),
            false,
            "one provider initiation per stored order",
          );
          const order = {
            requestId: body.requestId,
            orderId: `fixture-${body.requestId}`,
            amount: body.amount,
            status: "PENDING",
          };
          orders.set(body.requestId, order);
          return Response.json({
            statuscode: "TXN",
            order_id: order.orderId,
            amount: order.amount,
            payment_link: `https://checkout.test/${body.requestId}`,
          });
        }
        assert.equal(url, "https://api.nixasoft.in/api/service/check-status");
        assert.deepEqual(Object.keys(body), ["requestId"]);
        checks++;
        const order = orders.get(body.requestId);
        assert.ok(order);
        await sleep(30);
        return Response.json({
          ...order,
          service: "PG5_FIXTURE_ONLY",
          charges: "1.00",
          settlement_amount: "99.00",
          utr: "FIXTURE-UTR",
          mode: "UPI",
        });
      },
    });
    const service = createSilverPg5Service({
      repository,
      calculator,
      provider,
    });
    const input = (userId) => ({
      userId,
      amount: "100.00",
      idempotencyKey: randomUUID(),
    });
    const ref = (payment, userId) => ({
      requestId: payment.request_id,
      userId,
    });
    async function read(userId, paymentId) {
      const [[wallet]] = await db.execute(
        "SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id = ?",
        [userId],
      );
      const [ledger] = await db.execute(
        "SELECT entry_type, CAST(amount AS CHAR) AS amount, CAST(balance_before AS CHAR) AS beforeBalance, CAST(balance_after AS CHAR) AS afterBalance FROM wallet_ledger_entries WHERE payment_id = ? ORDER BY id",
        [paymentId],
      );
      const [rewards] = await db.execute(
        "SELECT CAST(points AS CHAR) AS points FROM reward_ledger_entries WHERE payment_id = ?",
        [paymentId],
      );
      const [coins] = await db.execute(
        "SELECT CAST(coins AS CHAR) AS coins FROM coin_ledger_entries WHERE payment_id = ?",
        [paymentId],
      );
      const [[row]] = await db.execute(
        "SELECT status,reconciliation_required FROM payment_transactions WHERE id = ?",
        [paymentId],
      );
      const [events] = await db.execute(
        "SELECT new_state FROM payment_state_events WHERE payment_id = ? ORDER BY id",
        [paymentId],
      );
      return {
        balance: wallet.balance,
        ledger,
        rewards,
        coins,
        row,
        events: events.map((event) => event.new_state),
      };
    }

    await t.test(
      "real pricing and KYC eligibility; concurrent idempotency creates only one order",
      async () => {
        const userId = await customer();
        const deniedId = await customer(false);
        const startCount = initiations;
        await assert.rejects(service.initiate(input(deniedId)), {
          code: "PG5_CUSTOMER_INELIGIBLE",
        });
        assert.equal(initiations, startCount);
        const request = input(userId);
        const [a, b] = await Promise.all([
          service.initiate(request),
          service.initiate(request),
        ]);
        assert.equal(a.request_id, b.request_id);
        assert.equal(initiations, startCount + 1);
        assert.equal(a.amount, "100.00"); // Customer pays gross, not gross plus charge.
        assert.equal(a.walletCredit, "92.00");
        assert.equal(a.cashback, "0.00");
        assert.equal(a.rewardPoints, "0");
        assert.equal(a.coinsEarned, "50.000000");
        const [[count]] = await db.execute(
          "SELECT COUNT(*) AS count FROM payment_transactions WHERE user_id = ?",
          [userId],
        );
        assert.equal(Number(count.count), 1);
        await assert.rejects(
          service.initiate({ ...request, amount: "101.00" }),
          { code: "IDEMPOTENCY_KEY_REUSED" },
        );
        await assert.rejects(service.refresh(ref(a, deniedId)), {
          code: "PG5_NOT_FOUND",
        });
        const persisted = await read(userId, a.transactionId);
        assert.equal(persisted.balance, "0.00");
        assert.equal(persisted.row.status, "PENDING");
        assert.deepEqual(persisted.events, ["INITIATED", "PENDING"]);
      },
    );

    await t.test(
      "simultaneous verified success settles wallet and coins exactly once",
      async () => {
        const userId = await customer();
        const payment = await service.initiate(input(userId));
        orders.get(payment.request_id).status = "SUCCESS";
        const before = checks;
        const results = await Promise.all([
          service.refresh(ref(payment, userId)),
          service.refresh(ref(payment, userId)),
        ]);
        assert.ok(results.every((result) => result.status === "SUCCESS"));
        assert.ok(checks > before);
        const settled = await read(userId, payment.transactionId);
        assert.equal(settled.balance, "92.00");
        assert.deepEqual(settled.ledger, [
          {
            entry_type: "CREDIT",
            amount: "92.00",
            beforeBalance: "0.00",
            afterBalance: "92.00",
          },
        ]);
        assert.deepEqual(settled.rewards, []);
        assert.deepEqual(settled.coins, [{ coins: "50.000000" }]);
        assert.deepEqual(settled.events, ["INITIATED", "PENDING", "SUCCESS"]);
        assert.equal(settled.row.reconciliation_required, 0);
        await service.refresh(ref(payment, userId));
        assert.deepEqual(await read(userId, payment.transactionId), settled);
        await assert.rejects(
          db.execute(
            "UPDATE wallet_ledger_entries SET reason = 'tampered' WHERE payment_id = ?",
            [payment.transactionId],
          ),
        );
      },
    );

    await t.test(
      "pending and failed provider results never credit the wallet",
      async () => {
        const userId = await customer();
        const payment = await service.initiate(input(userId));
        assert.equal(
          (await service.refresh(ref(payment, userId))).status,
          "PENDING",
        );
        orders.get(payment.request_id).status = "FAILED";
        assert.equal(
          (await service.refresh(ref(payment, userId))).status,
          "FAILED",
        );
        const stored = await read(userId, payment.transactionId);
        assert.equal(stored.balance, "0.00");
        assert.deepEqual(stored.ledger, []);
        assert.deepEqual(stored.rewards, []);
        assert.deepEqual(stored.coins, []);
        assert.deepEqual(stored.events, ["INITIATED", "PENDING", "FAILED"]);
      },
    );

    await t.test(
      "real InnoDB rollback after second ledger write fails; safe retry credits once",
      async () => {
        const userId = await customer();
        const payment = await service.initiate(input(userId));
        orders.get(payment.request_id).status = "SUCCESS";
        // Inject a failure on the coin ledger insert after the wallet ledger insert ran.
        await db.query(`CREATE TRIGGER pg5_fixture_fail_coin BEFORE INSERT ON coin_ledger_entries FOR EACH ROW
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture ledger failure'`);
        try {
          await assert.rejects(service.refresh(ref(payment, userId)), {
            code: "PG5_RECONCILIATION_REQUIRED",
          });
          const rolledBack = await read(userId, payment.transactionId);
          assert.equal(rolledBack.balance, "0.00");
          assert.deepEqual(rolledBack.ledger, []);
          assert.deepEqual(rolledBack.rewards, []);
          assert.deepEqual(rolledBack.coins, []);
          assert.equal(rolledBack.row.status, "PENDING");
          assert.equal(rolledBack.row.reconciliation_required, 1);
          assert.deepEqual(rolledBack.events, ["INITIATED", "PENDING"]);
        } finally {
          await db.query("DROP TRIGGER pg5_fixture_fail_coin");
        }
        assert.equal(
          (await service.refresh(ref(payment, userId))).status,
          "SUCCESS",
        );
        const settled = await read(userId, payment.transactionId);
        assert.equal(settled.balance, "92.00");
        assert.equal(settled.ledger.length, 1);
        assert.equal(settled.rewards.length, 0);
        assert.deepEqual(settled.coins, [{ coins: "50.000000" }]);
      },
    );
  },
);
