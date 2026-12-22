import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";

// Dedicated loopback MySQL 8.4 service only. Never read backend/.env or
// application DB credentials. Both flags are required; unit tests strip them.
const enabled =
  process.env.PAYTEAM_SILVER_PG5_MYSQL_TEST === "1" &&
  process.env.PAYTEAM_SILVER_PG5_LOCAL_FIXTURE === "1";
const GATEWAY = "SILVER_PG_5";
const migrationDir = new URL("../database/migrations/", import.meta.url);

test(
  "Silver PG 5 on isolated MySQL 8.4 with actual migrations and settlement",
  {
    skip: enabled ? false : "opt-in disposable local MySQL fixture",
    timeout: 300000,
  },
  async (t) => {
    assert.equal(process.env.APP_ENV, "test", "Set APP_ENV=test explicitly");
    assert.equal(process.env.NODE_ENV, "test", "Set NODE_ENV=test explicitly");
    const schema = `payteam_pg5_test_${randomUUID().replaceAll("-", "")}`;
    assert.match(schema, /^payteam_pg5_test_[0-9a-f]{32}$/);
    // Dedicated synthetic credentials and port, not configurable via inherited DB_*.
    const options = {
      host: "127.0.0.1",
      port: 3318,
      user: "root",
      password: "payteam-disposable-mysql-only",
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
        `Local fixture connection failed (${error.code || error.name})`,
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
    const expectedNumbers = Array.from({ length: 43 }, (_, i) =>
      String(i + 1).padStart(3, "0"),
    );
    expectedNumbers.splice(14, 0, "014");
    // expectedNumbers.push("047", "048", "049", "050", "051", "052", "053", "054");
    expectedNumbers.push(
      "047",
      "048",
      "049",
      "050",
      "051",
      "052",
      "053",
      "055",
    );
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
      DB_PASSWORD: options.password,
      PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
      PAYTEAM_PG5_UNIFORM_OPERATOR_CODES: "",
      PAYTEAM_PG5_PROVIDER_MODE_MAP: JSON.stringify(
        Object.fromEntries(
          ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"].map((code) => [
            "fixture-" + code,
            code,
          ]),
        ),
      ),
      PAYTEAM_PG5_MIN_AMOUNT: "100",
      PAYTEAM_PG5_MAX_AMOUNT: "5000",
      PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24",
      NIXASOFT_SILVER_PG_5_ENABLED: "true",
      NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-pg5-fixture-token",
      NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "PG5_FIXTURE_ONLY",
      NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
      NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/return",
    });
    defaultPool = (await import("../src/config/db.js")).default;
    const { createPayinRepository } =
      await import("../src/modules/payments/payin/payin.repository.js");
    const { createPayinLifecycle } =
      await import("../src/modules/payments/payin/payinLifecycle.service.js");
    const { createSilverPg5Provider } =
      await import("../src/modules/payments/payin/providers/pg5.provider.js");
    db = mysql.createPool({ ...options, database: schema, connectionLimit: 6 });
    const [[poolSchema]] = await db.query("SELECT DATABASE() AS name");
    assert.equal(
      poolSchema.name,
      schema,
      "Pool must use only the isolated fixture",
    );
    const repository = createPayinRepository(db);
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
    const { approveFixtureKyc } =
      await import("../src/modules/kyc/productionKyc.fixture.js");
    const [version] = await db.execute(
      "INSERT INTO scheme_versions (scheme_id,version_number,created_by) VALUES (1,1,?)",
      [actor],
    );
    const versionId = String(version.insertId);
    // Activate only in the disposable fixture; never in the shared database.
    await db.execute("UPDATE services SET status = 1 WHERE code = 'Silver 5'");
    await db.execute(
      "INSERT INTO operators (code,name,operator_type,status) VALUES ('CORPORATE','Corporate','PAYMENT_METHOD',1) ON DUPLICATE KEY UPDATE status=1",
    );
    await db.execute(
      "UPDATE operators SET status=1 WHERE code IN ('UPI','VISA','RUPAY','MASTERCARD','CORPORATE')",
    );
    await db.execute(`INSERT INTO service_operators (service_id,operator_id,status)
    SELECT s.id,o.id,1 FROM services s CROSS JOIN operators o
    WHERE s.code='Silver 5' AND o.code IN ('UPI','VISA','RUPAY','MASTERCARD','CORPORATE')
    ON DUPLICATE KEY UPDATE status=1`);
    await db.execute(
      "INSERT INTO scheme_services (scheme_version_id,service_id,status) SELECT ?,id,1 FROM services WHERE code = 'Silver 5'",
      [versionId],
    );
    await db.execute(
      `INSERT INTO scheme_operator_pricing
    (scheme_version_id, service_id, operator_id, charge, cashback, commission, instant_charge, coins_multiplier)
    SELECT ?, s.id, o.id, CASE WHEN o.code='VISA' THEN ? ELSE ? END, ?, NULL, ?, '0.5000'
    FROM services s CROSS JOIN operators o WHERE s.code='Silver 5'
      AND o.code IN ('UPI','VISA','RUPAY','MASTERCARD','CORPORATE')`,
      [
        versionId,
        JSON.stringify({ type: "flat", value: "7.00" }),
        JSON.stringify({ type: "flat", value: "8.00" }),
        JSON.stringify({ type: "disabled" }),
        JSON.stringify({ type: "flat", value: "1.00" }),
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
          `+919${String(serial).padStart(9, "0")}`,
        ],
      );
      const id = String(result.insertId);
      await db.execute("INSERT INTO user_wallets (user_id) VALUES (?)", [id]);
      if (approved) await approveFixtureKyc(db, id, actor);
      else
        await db.execute(
          "INSERT INTO kyc_cases (user_id,status) VALUES (?,'pending')",
          [id],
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
          assert.equal(body.amount, "101.00");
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
          settlement_amount: "100.00",
          utr: order.utr ?? "FIXTURE-UTR",
          mode: order.mode ?? "fixture-UPI",
        });
      },
    });
    const service = createPayinLifecycle({ repository, calculator, provider });
    const secondService = createPayinLifecycle({
      repository: createPayinRepository(db),
      provider,
    });
    async function input(userId, settlementType = "INSTANT") {
      const quote = await service.preview({
        userId,
        amount: "101.00",
        settlementType,
      });
      assert.equal(quote.methods.length, 5);
      return {
        userId,
        amount: "101.00",
        settlementType,
        idempotencyKey: randomUUID(),
        pricingFingerprint: quote.pricingFingerprint,
      };
    }
    async function initiate(userId, settlementType) {
      return service.initiate(await input(userId, settlementType));
    }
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
        await assert.rejects(input(deniedId), {
          code: "FINANCIAL_KYC_REQUIRED",
        });
        assert.equal(initiations, startCount);
        const request = await input(userId);
        const [a, b] = await Promise.all([
          service.initiate(request),
          service.initiate(request),
        ]);
        assert.equal(a.request_id, b.request_id);
        assert.equal(initiations, startCount + 1);
        assert.equal(a.amount, "101.00"); // Customer pays gross, not gross plus charge.
        assert.equal(a.walletCredit, null);
        assert.equal(a.cashback, "0.00");
        assert.equal(a.rewardPoints, "0");
        assert.equal(a.coinsEarned, null);
        const [[count]] = await db.execute(
          "SELECT COUNT(*) AS count FROM payment_transactions WHERE user_id = ?",
          [userId],
        );
        assert.equal(Number(count.count), 1);
        await assert.rejects(
          service.initiate({ ...request, amount: "102.00" }),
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
        const payment = await initiate(userId);
        orders.get(payment.request_id).status = "SUCCESS";
        const before = checks;
        const results = await Promise.all([
          service.refresh(ref(payment, userId)),
          secondService.refresh(ref(payment, userId)),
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
        assert.deepEqual(settled.coins, [{ coins: "50.500000" }]);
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
        const payment = await initiate(userId);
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
        const payment = await initiate(userId);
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
        assert.deepEqual(settled.coins, [{ coins: "50.500000" }]);
      },
    );

    await t.test(
      "verified VISA pricing and concurrent T+1 release after 24 hours",
      async () => {
        const userId = await customer();
        const payment = await initiate(userId, "T_PLUS_1");
        const order = orders.get(payment.request_id);
        order.status = "SUCCESS";
        order.mode = "fixture-VISA";
        const verified = await service.refresh(ref(payment, userId));
        assert.equal(verified.settlementStatus, "AWAITING_RELEASE");
        assert.equal(verified.walletCredit, "94.00");
        assert.equal(
          (await read(userId, payment.transactionId)).balance,
          "0.00",
        );
        assert.equal(
          await repository.releaseProviderT1({ requestId: payment.request_id }),
          false,
        );
        // Advance only this disposable fixture's completed timestamp, not the real clock.
        await db.execute(
          "UPDATE payment_transactions SET completed_at=UTC_TIMESTAMP(3)-INTERVAL 25 HOUR WHERE id=?",
          [payment.transactionId],
        );
        const other = createPayinRepository(db);
        const releases = await Promise.all([
          repository.releaseProviderT1({ requestId: payment.request_id }),
          other.releaseProviderT1({ requestId: payment.request_id }),
        ]);
        assert.deepEqual(releases.sort(), [false, true]);
        const settled = await read(userId, payment.transactionId);
        assert.equal(settled.balance, "94.00");
        assert.equal(settled.ledger.length, 1);
        assert.deepEqual(settled.coins, [{ coins: "50.500000" }]);
      },
    );

    await t.test(
      "only a dedicated confirmed clearing response qualifies net posted principal once",
      async () => {
        // Synthetic contract, not a claim about live provider response fields.
        process.env.PAYTEAM_PG5_PAYOUT_CLEARING = JSON.stringify({
          field: "clearing_status",
          value: "CLEARED",
          revision: "fixture-1",
          operators: ["UPI"],
        });
        try {
          const owner = await customer();
          const ready = await initiate(owner);
          Object.assign(orders.get(ready.request_id), {
            status: "SUCCESS",
            clearing_status: "CLEARED",
            utr: "TEST-" + owner,
          });
          await service.refresh(ref(ready, owner));
          const [instant] = await db.execute(
            "SELECT CAST(delta_paise AS CHAR) AS amount FROM payout_eligibility_events WHERE user_id=? AND kind='GRANT'",
            [owner],
          );
          assert.deepEqual(instant, [{ amount: "9200" }]);
          for (const type of ["INSTANT", "T_PLUS_1"]) {
            const userId = await customer();
            const payment = await initiate(userId, type);
            const order = orders.get(payment.request_id);
            const grants = async () =>
              (
                await db.execute(
                  "SELECT CAST(delta_paise AS CHAR) AS amount FROM payout_eligibility_events WHERE user_id=? AND kind='GRANT'",
                  [userId],
                )
              )[0];
            order.status = "SUCCESS";
            order.utr = "TEST-" + userId;
            await service.refresh(ref(payment, userId));
            if (type === "T_PLUS_1") {
              assert.equal(
                await repository.releaseProviderT1({
                  requestId: payment.request_id,
                }),
                false,
              );
              assert.deepEqual(await grants(), []);
              await db.execute(
                "UPDATE payment_transactions SET completed_at=UTC_TIMESTAMP(3)-INTERVAL 25 HOUR WHERE id=?",
                [payment.transactionId],
              );
              assert.equal(
                await repository.releaseProviderT1({
                  requestId: payment.request_id,
                }),
                true,
              );
            }
            await service.refresh(ref(payment, userId));
            assert.deepEqual(await grants(), []);
            order.clearing_status = "CLEARED";
            await Promise.all([
              service.refresh(ref(payment, userId)),
              secondService.refresh(ref(payment, userId)),
            ]);
            assert.deepEqual(await grants(), [
              { amount: type === "INSTANT" ? "9200" : "9300" },
            ]);
            assert.equal(
              (await read(userId, payment.transactionId)).ledger.length,
              1,
            );
            const count = checks;
            await service.refresh(ref(payment, userId));
            assert.equal(checks, count);
          }
        } finally {
          delete process.env.PAYTEAM_PG5_PAYOUT_CLEARING;
        }
      },
    );
  },
);
