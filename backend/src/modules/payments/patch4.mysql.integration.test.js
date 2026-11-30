import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomInt, randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { createNixasoftCallbackService } from "./nixasoftCallback.service.js";
import "../../config/env.js";

const FLAG = "PATCH4_MYSQL_TEST";
const BASE_DATABASE = "payteam_kyc";
const GATEWAY_CODE = "SILVER_PG_5";
const RUN_ID = randomUUID().replace(/-/g, "");
const ENABLED = process.env[FLAG] === "1";

const TABLES = [
  "roles",
  "companies",
  "schemes",
  "users",
  "user_wallets",
  "scheme_versions",
  "payment_gateway_configs",
  "payment_transactions",
  "payment_callback_events",
  "payment_state_events",
  "wallet_ledger_entries",
  "reward_ledger_entries",
];

const REQUIRED_TRIGGERS = [
  "scheme_versions_insert_draft",
  "payment_state_events_no_update",
  "payment_state_events_no_delete",
  "payment_callback_events_no_update",
  "payment_callback_events_no_delete",
  "wallet_ledger_entries_no_update",
  "wallet_ledger_entries_no_delete",
  "reward_ledger_entries_no_update",
  "reward_ledger_entries_no_delete",
];

function quoteIdentifier(value) {
  assert.match(value, /^[A-Za-z0-9_]+$/);
  return `\`${value}\``;
}

function repositoryDb(connection) {
  return {
    execute: (...args) => connection.execute(...args),
    async getConnection() {
      return {
        execute: (...args) => connection.execute(...args),
        async beginTransaction() { await connection.beginTransaction(); },
        async commit() { await connection.commit(); },
        async rollback() { try { await connection.rollback(); } catch { /* Preserve the original failure. */ } },
        release() {},
      };
    },
  };
}

test("Patch 4 Add Money settlement on real MySQL/InnoDB tables", {
  skip: ENABLED ? false : `set ${FLAG}=1 to enable the Aiven staging integration test`,
}, async (t) => {
  assert.equal(process.env[FLAG], "1", `${FLAG} must explicitly enable MySQL integration tests`);
  assert.equal(process.env.APP_ENV, "test", "Patch 4 MySQL tests require APP_ENV=test");
  assert.equal(process.env.DB_NAME, BASE_DATABASE, `Patch 4 MySQL tests require DB_NAME=${BASE_DATABASE}`);

  const { getDatabaseConfig } = await import("../../config/db.js");
  const { createMysqlPaymentRepository } = await import("./mysqlPayment.repository.js");
  const config = getDatabaseConfig();
  assert.equal(config.database, BASE_DATABASE);

  const schema = `${BASE_DATABASE}_patch4_${RUN_ID}`;
  quoteIdentifier(schema);

  const connections = [];
  const cleanupErrors = [];
  let setupConnection = null;
  let schemaCreated = false;

  t.after(async () => {
    for (const connection of connections) {
      if (connection === setupConnection) continue;
      try { await connection.end(); } catch (error) { cleanupErrors.push(error); }
    }
    if (setupConnection && schemaCreated) {
      try {
        await setupConnection.query("SET FOREIGN_KEY_CHECKS = 0");
        await setupConnection.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(schema)}`);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (setupConnection) {
      try { await setupConnection.end(); } catch (error) { cleanupErrors.push(error); }
    }
    if (cleanupErrors.length) {
      throw new AggregateError(cleanupErrors, "Patch 4 MySQL integration cleanup failed");
    }
  });

  async function connectToSchema() {
    const connection = await mysql.createConnection({ ...config, timezone: "Z" });
    connections.push(connection);
    await connection.query(`USE ${quoteIdentifier(schema)}`);
    await connection.query("SET SESSION innodb_lock_wait_timeout = 10");
    return connection;
  }

  setupConnection = await mysql.createConnection({ ...config, timezone: "Z" });
  connections.push(setupConnection);
  await setupConnection.query(`CREATE DATABASE ${quoteIdentifier(schema)}`);
  schemaCreated = true;
  await setupConnection.query(`USE ${quoteIdentifier(schema)}`);
  // No migrations are executed: clone the already-migrated table shapes into an
  // isolated schema, then copy only the append-only triggers needed by Patch 4.
  await setupConnection.query("SET FOREIGN_KEY_CHECKS = 0");
  for (const table of TABLES) {
    await setupConnection.query(
      `CREATE TABLE ${quoteIdentifier(schema)}.${quoteIdentifier(table)}
         LIKE ${quoteIdentifier(BASE_DATABASE)}.${quoteIdentifier(table)}`,
    );
  }
  await setupConnection.query("SET FOREIGN_KEY_CHECKS = 1");

  const [engines] = await setupConnection.query(
    `SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${TABLES.map(() => "?").join(", ")})`,
    [schema, ...TABLES],
  );
  assert.equal(engines.length, TABLES.length);
  for (const row of engines) assert.equal(row.ENGINE, "InnoDB", `${row.TABLE_NAME} must use InnoDB`);

  const [triggerRows] = await setupConnection.query(
    `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
       FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = ? AND EVENT_OBJECT_TABLE IN (${TABLES.map(() => "?").join(", ")})`,
    [BASE_DATABASE, ...TABLES],
  );
  const triggerNames = new Set(triggerRows.map((row) => row.TRIGGER_NAME));
  for (const name of REQUIRED_TRIGGERS) {
    assert.ok(triggerNames.has(name), `Migrated schema is missing trigger ${name}`);
  }
  for (const row of triggerRows) {
    assert.ok(["BEFORE", "AFTER"].includes(row.ACTION_TIMING));
    assert.ok(["INSERT", "UPDATE", "DELETE"].includes(row.EVENT_MANIPULATION));
    await setupConnection.query(
      `CREATE TRIGGER ${quoteIdentifier(row.TRIGGER_NAME)} ${row.ACTION_TIMING} ${row.EVENT_MANIPULATION}
         ON ${quoteIdentifier(row.EVENT_OBJECT_TABLE)} FOR EACH ROW ${row.ACTION_STATEMENT}`,
    );
  }

  const [roles] = await setupConnection.query(
    `INSERT INTO roles (id, name, slug) VALUES (2, 'Patch4 Customer', 'CUST')`,
  );
  assert.equal(roles.affectedRows, 1);
  const [schemes] = await setupConnection.query(
    `INSERT INTO schemes (id, name, status, code)
     VALUES (1, ?, 1, ?)`,
    [`Patch4 Scheme ${RUN_ID}`, `PATCH4-${RUN_ID.slice(0, 8).toUpperCase()}`],
  );
  assert.equal(schemes.affectedRows, 1);
  // Explicitly disabled: the test injects its own verifier and never contacts NixaSoft.
  const [gateways] = await setupConnection.query(
    `INSERT INTO payment_gateway_configs
       (gateway_code, classification, endpoint_suffix, credential_env_key, enabled,
        callback_auth_confirmed, checkout_host_allowlist)
     VALUES (?, 'SILVER', NULL, 'NIXASOFT_SILVER_PG_5_API_TOKEN', 0, 0, NULL)`,
    [GATEWAY_CODE],
  );
  assert.equal(gateways.affectedRows, 1, `Test gateway ${GATEWAY_CODE} must remain disabled`);

  const authenticateCallback = async ({ event, transaction }) => (
    process.env[FLAG] === "1"
    && event.description === RUN_ID
    && transaction.gateway_code === GATEWAY_CODE
  );

  async function createFixture(label) {
    const requestId = `patch4-${label}-${RUN_ID}`;
    const orderId = `order-${label}-${RUN_ID}`;
    const email = `${label}.${RUN_ID}@staging.invalid`;
    const mobile = `9${String(randomInt(1000000000, 9999999999))}`;
    const idempotencyKey = `idem-${label}-${RUN_ID}`;
    const idempotencyPayloadHash = createHash("sha256").update(idempotencyKey).digest("hex");

    const [user] = await setupConnection.query(
      `INSERT INTO users (name, email, mobile, role_id, scheme_id, password_hash, status)
       VALUES (?, ?, ?, 2, 1, ?, 'active')`,
      [`Patch4 ${label}`, email, mobile, createHash("sha256").update(email).digest("hex")],
    );
    const userId = String(user.insertId);
    await setupConnection.query(
      `INSERT INTO user_wallets (user_id, mainbalance) VALUES (?, '0.00')`,
      [userId],
    );
    const [version] = await setupConnection.query(
      `INSERT INTO scheme_versions (scheme_id, version_number, status, created_by)
       VALUES (1, ?, 'draft', ?)`,
      [randomInt(1000000000, 2000000000), userId],
    );
    const schemeVersionId = String(version.insertId);
    const [payment] = await setupConnection.query(
      `INSERT INTO payment_transactions
         (request_id, idempotency_key, idempotency_payload_hash, user_id, scheme_id, scheme_version_id,
          gateway_code, requested_amount_paise, payable_amount_paise, wallet_credit_paise,
          cashback_paise, reward_points, currency, status, provider_order_id, charge_snapshot,
          calculation_snapshot)
       VALUES (?, ?, ?, ?, 1, ?, ?, 10000, 10800, 10000, 200, 20, 'INR', 'PENDING', ?, ?, ?)`,
      [requestId, idempotencyKey, idempotencyPayloadHash, userId, schemeVersionId, GATEWAY_CODE, orderId,
        JSON.stringify({ fixture: label }), JSON.stringify({ fixture: label })],
    );
    return { userId, paymentId: String(payment.insertId), requestId, orderId };
  }

  function callbackEvent(fixture, overrides = {}) {
    return {
      status: "SUCCESS",
      requestId: fixture.requestId,
      orderId: fixture.orderId,
      amount: "108.00",
      mode: "DEBIT_CARD",
      description: RUN_ID,
      ...overrides,
    };
  }

  function expectedFingerprint(event) {
    const safeFields = ["status", "requestId", "orderId", "amount", "utr", "mode", "bankName", "description"];
    const safePayload = Object.fromEntries(
      safeFields.filter((key) => event[key] !== undefined).map((key) => [key, event[key]]),
    );
    return createHash("sha256")
      .update(JSON.stringify({ payload: safePayload, authenticationVerified: true }))
      .digest("hex");
  }

  async function readSettlement(paymentId) {
    const [[payment]] = await setupConnection.query(
      `SELECT user_id, status, payable_amount_paise, wallet_credit_paise, cashback_paise, reward_points, utr, payment_method
         FROM payment_transactions WHERE id = ?`,
      [paymentId],
    );
    const [[wallet]] = await setupConnection.query(
      "SELECT mainbalance FROM user_wallets WHERE user_id = ?",
      [payment.user_id],
    );
    const [ledger] = await setupConnection.query(
      `SELECT entry_type, amount, balance_before, balance_after, idempotency_key
         FROM wallet_ledger_entries WHERE payment_id = ? ORDER BY id`,
      [paymentId],
    );
    const [rewards] = await setupConnection.query(
      "SELECT points, idempotency_key FROM reward_ledger_entries WHERE payment_id = ? ORDER BY id",
      [paymentId],
    );
    const [stateEvents] = await setupConnection.query(
      `SELECT previous_state, new_state, reason FROM payment_state_events WHERE payment_id = ? ORDER BY id`,
      [paymentId],
    );
    const [callbacks] = await setupConnection.query(
      `SELECT processing_status, authentication_verified, event_fingerprint
         FROM payment_callback_events WHERE payment_id = ? ORDER BY id`,
      [paymentId],
    );
    return { payment, wallet, ledger, rewards, stateEvents, callbacks };
  }

  const primaryConnection = await connectToSchema();
  const repository = createMysqlPaymentRepository(repositoryDb(primaryConnection));
  assert.equal(typeof repository.processAddMoneyCallbackAtomically, "function");
  const service = createNixasoftCallbackService({ repository, authenticateCallback });

  await t.test("authenticated callback settles wallet, cashback, points and state events", async () => {
    const fixture = await createFixture("success");
    const firstEvent = callbackEvent(fixture, { utr: `UTR-${RUN_ID}` });
    const result = await service.receive(firstEvent);
    assert.deepEqual(result, { accepted: true, duplicate: false, status: "SUCCESS", settled: true, credited: true });

    const settled = await readSettlement(fixture.paymentId);
    assert.equal(settled.payment.status, "SUCCESS");
    assert.equal(String(settled.payment.payable_amount_paise), "10800");
    assert.equal(String(settled.payment.wallet_credit_paise), "10000");
    assert.equal(String(settled.payment.cashback_paise), "200");
    assert.equal(String(settled.payment.reward_points), "20");
    assert.equal(settled.payment.utr, `UTR-${RUN_ID}`);
    assert.equal(settled.payment.payment_method, "DEBIT_CARD");
    assert.equal(settled.wallet.mainbalance, "102.00");

    assert.deepEqual(settled.ledger.map((row) => row.entry_type), ["CREDIT", "CASHBACK"]);
    assert.deepEqual(settled.ledger.map((row) => row.amount), ["100.00", "2.00"]);
    assert.deepEqual(settled.ledger.map((row) => row.balance_before), ["0.00", "100.00"]);
    assert.deepEqual(settled.ledger.map((row) => row.balance_after), ["100.00", "102.00"]);
    assert.equal(settled.ledger[0].idempotency_key, createHash("sha256").update(`${fixture.requestId}:add-money`).digest("hex"));
    assert.equal(settled.ledger[1].idempotency_key, createHash("sha256").update(`${fixture.requestId}:cashback`).digest("hex"));

    assert.equal(settled.rewards.length, 1);
    assert.equal(String(settled.rewards[0].points), "20");
    assert.equal(settled.rewards[0].idempotency_key, createHash("sha256").update(`${fixture.requestId}:reward-points`).digest("hex"));

    assert.equal(settled.stateEvents.length, 1);
    assert.deepEqual(
      [settled.stateEvents[0].previous_state, settled.stateEvents[0].new_state, settled.stateEvents[0].reason],
      ["PENDING", "SUCCESS", "PROVIDER_SUCCESS_CALLBACK"],
    );
    assert.equal(settled.callbacks.length, 1);
    assert.equal(settled.callbacks[0].processing_status, "PROCESSED");
    assert.equal(Number(settled.callbacks[0].authentication_verified), 1);
    assert.match(settled.callbacks[0].event_fingerprint, /^[a-f0-9]{64}$/);
    const recordedFingerprint = settled.callbacks[0].event_fingerprint;
    assert.equal(recordedFingerprint, expectedFingerprint(firstEvent));

    const replayEvent = callbackEvent(fixture, { utr: `UTR-${RUN_ID}` });
    assert.deepEqual(replayEvent, firstEvent, "replay must use the exact same authenticated callback");
    const replay = await service.receive(replayEvent);
    assert.equal(replay.accepted, true);
    assert.equal(replay.duplicate, true);
    assert.equal(replay.status, "SUCCESS");
    assert.equal(replay.settled, true);
    assert.equal(replay.credited, false);

    const afterReplay = await readSettlement(fixture.paymentId);
    assert.equal(afterReplay.wallet.mainbalance, settled.wallet.mainbalance);
    assert.equal(afterReplay.wallet.mainbalance, "102.00");
    assert.equal(afterReplay.ledger.length, settled.ledger.length);
    assert.equal(afterReplay.ledger.length, 2);
    assert.equal(afterReplay.rewards.length, settled.rewards.length);
    assert.equal(afterReplay.rewards.length, 1);
    assert.equal(afterReplay.stateEvents.length, settled.stateEvents.length);
    assert.equal(afterReplay.stateEvents.length, 1);
    assert.equal(afterReplay.callbacks.length, settled.callbacks.length);
    assert.equal(afterReplay.callbacks.length, 1);
    assert.equal(afterReplay.callbacks[0].event_fingerprint, recordedFingerprint);
  });

  await t.test("concurrent callbacks with different fingerprints settle at most once", async () => {
    const fixture = await createFixture("concurrent");
    const secondaryConnection = await connectToSchema();
    const repositoryB = createMysqlPaymentRepository(repositoryDb(secondaryConnection));
    const serviceA = createNixasoftCallbackService({ repository, authenticateCallback });
    const serviceB = createNixasoftCallbackService({ repository: repositoryB, authenticateCallback });
    const common = callbackEvent(fixture);

    const results = await Promise.allSettled([
      serviceA.receive({ ...common, utr: `CONCURRENT-A-${RUN_ID}` }),
      serviceB.receive({ ...common, utr: `CONCURRENT-B-${RUN_ID}` }),
    ]);
    const accepted = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(accepted.length, 1, "exactly one concurrent callback must settle");
    assert.equal(rejected.length, 1, "exactly one concurrent callback must be rejected");
    assert.equal(accepted[0].value.credited, true);
    assert.equal(rejected[0].reason.code, "PAYMENT_ALREADY_SETTLED");

    const settled = await readSettlement(fixture.paymentId);
    assert.equal(settled.payment.status, "SUCCESS");
    assert.equal(settled.wallet.mainbalance, "102.00");
    assert.deepEqual(settled.ledger.map((row) => row.entry_type), ["CREDIT", "CASHBACK"]);
    assert.equal(settled.rewards.length, 1);
    assert.equal(settled.stateEvents.length, 1);
    assert.equal(settled.callbacks.length, 1);
  });
});
