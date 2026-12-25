import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import mysql from "mysql2/promise";

// Starts a brand-new loopback-only MySQL process and refuses to use a hosted
// server or inherited database credentials. Provider I/O is entirely mocked.
const executable = process.env.BBPS_TEST_MYSQLD;
const fixtureRoot = process.env.BBPS_TEST_FIXTURE_ROOT;
const backend = fileURLToPath(new URL("../", import.meta.url));

const ciFixture = process.env.GITHUB_ACTIONS === "true" &&
  process.env.PAYTEAM_BBPS_DISPOSABLE_MYSQL === "1";

async function startLocalMysql() {
  const dir = await mkdtemp(join(fixtureRoot, "bbps-mysql-"));
  const init = spawnSync(
    executable,
    [
      "--no-defaults",
      "--initialize-insecure",
      "--innodb-buffer-pool-size=32M",
      `--datadir=${dir}`,
      `--log-error=${join(dir, "init.log")}`,
    ],
    { encoding: "utf8", timeout: 30000, windowsHide: true },
  );
  assert.equal(
    init.status,
    0,
    init.error?.message || "Read fixture init.log",
  );
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  const daemon = spawn(
    executable,
    [
      "--no-defaults",
      `--datadir=${dir}`,
      `--port=${port}`,
      "--bind-address=127.0.0.1",
      "--mysqlx=OFF",
      "--innodb-buffer-pool-size=32M",
      "--default-time-zone=+00:00",
      "--sql-require-primary-key=ON",
      `--log-error=${join(dir, "mysql.log")}`,
    ],
    { stdio: "ignore", windowsHide: true },
  );
  return { port, daemon, password: "" };
}

test(
  "BBPS wallet debit, concurrent requests, status, Coins and reports on disposable MySQL",
  {
    skip:
      !ciFixture && (!executable || !fixtureRoot)
        ? "set BBPS_TEST_MYSQLD and BBPS_TEST_FIXTURE_ROOT"
        : false,
    timeout: 180000,
  },
  async (t) => {
    await import("../src/modules/auth/setupEnv.js");
    const { port, daemon, password } = ciFixture
      ? { port: 3320, password: "payteam-disposable-bbps-only" }
      : await startLocalMysql();
    let setup, db, defaultPool;
    t.after(async () => {
      try {
        await db?.end();
        await defaultPool?.end();
        await setup?.end();
      } finally {
        if (daemon && daemon.exitCode === null && daemon.signalCode === null)
          daemon.kill();
      }
    });
    const options = {
      host: "127.0.0.1",
      port,
      user: "root",
      password,
      timezone: "Z",
      supportBigNumbers: true,
      bigNumberStrings: true,
    };
    for (let i = 0; !setup && i < 80; i++) {
      setup = await mysql.createConnection(options).catch(() => null);
      if (!setup) await delay(200);
    }
    assert.ok(setup, "Disposable MySQL did not start");
    const [[{ version }]] = await setup.query("SELECT VERSION() AS version");
    assert.match(version, /^8\.4\./);
    t.diagnostic(`Oracle MySQL ${version}`);
    await setup.query("CREATE DATABASE payteam_kyc");
    Object.assign(process.env, {
      DB_HOST: options.host,
      DB_PORT: String(port),
      DB_NAME: "payteam_kyc",
      DB_USER: options.user,
      DB_PASSWORD: password,
      DB_SSL_CA: "",
    });
    const migration = spawnSync(process.execPath, ["database/migrate.js"], {
      cwd: backend,
      env: process.env,
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
    });
    assert.equal(
      migration.status,
      0,
      migration.error?.message || migration.stdout + "\n" + migration.stderr,
    );
    db = mysql.createPool({
      ...options,
      database: "payteam_kyc",
      connectionLimit: 6,
    });
    const { registerServices } =
      await import("../src/modules/scheme-management/serviceRegistry.js");
    const registryDb = await db.getConnection();
    try {
      await registryDb.execute(
        "UPDATE services SET status=0 WHERE code='BBPS'",
      );
      await registerServices(registryDb);
      const [[bbps]] = await registryDb.execute(
        "SELECT status FROM services WHERE code='BBPS'",
      );
      assert.equal(bbps.status, 0);
      await registryDb.execute(
        "UPDATE services SET status=1 WHERE code='BBPS'",
      );
      await registryDb.execute(
        "UPDATE payment_gateway_configs SET endpoint_suffix=NULL WHERE gateway_code='SILVER_PG_5'",
      );
      await assert.rejects(
        registerServices(registryDb),
        /endpoint mismatch for SILVER_PG_5/,
      );
      const [[gateway]] = await registryDb.execute(
        "SELECT endpoint_suffix FROM payment_gateway_configs WHERE gateway_code='SILVER_PG_5'",
      );
      assert.equal(gateway.endpoint_suffix, null);
      await registryDb.execute(
        "UPDATE payment_gateway_configs SET endpoint_suffix='nixa-silver-5' WHERE gateway_code='SILVER_PG_5'",
      );
    } finally {
      registryDb.release();
    }
    defaultPool = (await import("../src/config/db.js")).default;
    const { createBbpsOrdersRepository } =
      await import("../src/modules/payments/bbps/bbpsOrders.repository.js");
    const { createBbpsPaymentService } =
      await import("../src/modules/payments/bbps/bbpsPayment.service.js");
    const { createBbpsService } =
      await import("../src/modules/payments/bbps/bbps.service.js");
    const { resolveBbpsPricing } =
      await import("../src/modules/payments/bbps/bbps.repository.js");
    const { createCustomerReportsReader, createAdminReportsReader } =
      await import("../src/modules/payments/reports/customerReports.js");
    await db.execute(
      "INSERT INTO users (id,name,email,mobile,role_id,password_hash) VALUES (101,'Fixture Admin','admin@fixture.invalid','+910000000001',1,'fixture')",
    );
    await db.execute(
      "INSERT INTO users (id,name,email,mobile,role_id,scheme_id,password_hash) VALUES (102,'Fixture User','user@fixture.invalid','+919000000001',2,1,'fixture'),(103,'Other User','other@fixture.invalid','+919000000002',2,1,'fixture')",
    );
    const { approveFixtureKyc } = await import("../src/modules/kyc/productionKyc.fixture.js");
    for (const userId of ["102", "103"]) {
      await db.execute(
        "INSERT INTO user_wallets (user_id,mainbalance,lockamount) VALUES (?,2000.00,0.00)",
        [userId],
      );
      await approveFixtureKyc(db, userId, "101");
    }
    await db.execute(
      "INSERT INTO scheme_versions (id,scheme_id,version_number,created_by) VALUES (101,1,1,101)",
    );
    const model = (
      await import("../src/modules/scheme-management/schemeManagement.model.js")
    ).default;
    await db.execute(
      "INSERT INTO schemes (id, code, name, status) VALUES (202,'REGISTRY_TEST','Registry test',1)",
    );
    await db.execute(
      "INSERT INTO scheme_versions (id,scheme_id,version_number,created_by) VALUES (202,202,1,101)",
    );
    await db.execute(
      "INSERT INTO scheme_services (scheme_version_id,service_id,status) SELECT 202,id,1 FROM services WHERE code='BBPS'",
    );
    await model.initializeClonedAvailability(db, "202", "202", "101");
    const [[permission]] = await db.execute(
      "SELECT status FROM scheme_service_availability WHERE scheme_id=202",
    );
    assert.equal(permission.status, 1);
    const [[svc]] = await db.execute(
      "SELECT s.id AS serviceId,o.id AS operatorId FROM services s CROSS JOIN operators o WHERE s.code='BBPS' AND o.code='CREDIT_CARD'",
    );
    await db.execute(
      "INSERT INTO scheme_services (scheme_version_id,service_id,status) VALUES (101,?,1)",
      [svc.serviceId],
    );
    await model.ensureServiceIdentity(db, "1", svc.serviceId, "101");
    const permissionDefault = await model.findLiveAvailability(
      db,
      "1",
      svc.serviceId,
    );
    assert.equal(permissionDefault.status, 1);
    const { listMasterServices, setMasterService } =
      await import("../src/modules/scheme-management/masterAvailability.js");
    const rows = await listMasterServices();
    assert.ok(!rows.some((row) => row.code === "BBPSI"));
    const master = rows.find((row) => row.code === "BBPS");
    assert.equal(master.status, 1);
    const off = { status: 0, revision: master.revision };
    const attempts = await Promise.allSettled([
      setMasterService(master.id, off, "101"),
      setMasterService(master.id, off, "101"),
    ]);
    assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
    assert.equal(
      attempts.find((a) => a.status === "rejected").reason.statusCode,
      409,
    );
    const disabled = attempts.find((a) => a.status === "fulfilled").value;
    assert.equal(disabled.status, 0);
    await setMasterService(
      master.id,
      { status: 1, revision: disabled.revision },
      "101",
    );
    await assert.rejects(setMasterService(master.id, off, "101"), {
      statusCode: 409,
    });
    const [events] = await db.execute(
      "SELECT id FROM scheme_audit_events WHERE action='GLOBAL_SERVICE_STATUS_CHANGED'",
    );
    assert.equal(events.length, 2);
    await db.execute(
      `INSERT INTO scheme_operator_pricing (scheme_version_id,service_id,operator_id,charge,cashback,commission,instant_charge,coins_multiplier)
    VALUES (101,?,?,?, ?, NULL, NULL,'0.5000')`,
      [
        svc.serviceId,
        svc.operatorId,
        JSON.stringify({ type: "percentage", value: "5" }),
        JSON.stringify({ type: "disabled" }),
      ],
    );
    await db.execute(
      "UPDATE scheme_versions SET status='published',published_by=101,published_at=UTC_TIMESTAMP() WHERE id=101",
    );
    await db.execute(
      "INSERT INTO schemes (id, code, name, status) VALUES (203,'REGISTRY_ON','Registry on',1)",
    );
    await db.execute(
      "INSERT INTO scheme_versions (id,scheme_id,version_number,created_by) VALUES (203,203,1,101)",
    );
    await db.execute(
      "INSERT INTO scheme_services (scheme_version_id,service_id,status) VALUES (203,?,1)",
      [svc.serviceId],
    );
    await model.initializeClonedAvailability(db, "203", "203", "101");
    const [copies] = await db.execute(
      "SELECT status FROM scheme_service_availability WHERE scheme_id IN (202,203) ORDER BY scheme_id",
    );
    assert.deepEqual(
      copies.map((row) => row.status),
      [1, 1],
    );
    const data = new Map();
    const redis = {
      async set(key, value, { NX }) {
        if (NX && data.has(key)) return null;
        data.set(key, value);
        return "OK";
      },
      async get(key) {
        return data.get(key);
      },
    };
    const repo = createBbpsOrdersRepository({ db });
    const env = {
      BBPS_READ_ENABLED: "true",
      BBPS_STATUS_ENABLED: "true",
      BBPS_FETCH_BINDING_SECRET: "a".repeat(64),
    };
    let checks = 0,
      sends = 0,
      providerBalance = 300000n,
      status = { status: "UNKNOWN" };
    const client = {
      async fetchBill() {
        return {
          fetch_id: randomUUID(),
          customerName: "Fixture",
          billDate: "2026-12-01",
          billDueDate: "2026-12-25",
          billAmount: "2000.00",
          minimum_due: "50.00",
        };
      },
      async getBalancePaise() {
        assert.fail("PayTeam must not check the merchant balance before submitting");
      },
      async submitBillPayment(payload) {
        // Simulate the merchant wallet only: the provider receives principal,
        // then deducts principal plus its own flat fee.
        assert.equal(payload.amount, "1000.00");
        sends++;
        if (providerBalance < 101180n)
          return; // Simulated provider rejection; the response is not financial evidence.
        providerBalance -= 101180n;
        throw new Error("simulated lost response");
      },
      async getOrderStatus() {
        checks++;
        return status;
      },
    };
    const common = {
      env,
      client,
      getRedisClient: async () => redis,
      keyPrefix: "fixture",
      catalogue: { async requireOperator() {} },
    };
    const read = createBbpsService({
      ...common,
      resolvePricing: async (userId) => resolveBbpsPricing(userId),
      readPolicy: () => ({ minimum: 10000n, maximum: 5000000n, fetchSeconds: 300 }),
    });
    // Only test-injected policy allows dispatch; no real network function is called.
    const pay = createBbpsPaymentService({
      ...common,
      repository: repo,
      readPolicy: () => ({
        minimum: 100n,
        maximum: 10000000n,
        fetchSeconds: 300,
      }),
    });
    const card = { opcode: "TEST", mobile: "9999999999", card: "0012" };
    const quote = await read.fetchBill("102", card);
    const selected = await read.quoteAmount("102", { enquiryId: quote.enquiryId, amount: "1000.00" });
    const payload = { ...card, enquiryId: quote.enquiryId, amount: selected.quote.billAmount, expectedCustomerPayable: selected.quote.customerPayable };
    assert.equal(quote.bill.billAmount, "2000.00");
    assert.equal(selected.quote.billAmount, "1000.00");
    assert.equal(selected.quote.serviceCharge, "50.00");
    assert.equal(selected.quote.customerPayable, "1050.00");
    await db.execute(
      "UPDATE user_wallets SET lockamount=950.01 WHERE user_id=102",
    );
    await assert.rejects(pay.pay("102", payload, "key-wallet-short"), {
      code: "BBPS_INSUFFICIENT_WALLET",
    });
    await db.execute(
      "UPDATE user_wallets SET lockamount=0.00 WHERE user_id=102",
    );

    const [[untouched]] = await db.execute(
      "SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id=102",
    );
    assert.equal(untouched.balance, "2000.00");
    assert.equal(providerBalance, 300000n);
    assert.equal(sends, 0);

    // The wallet row was populated without any genuine settlement ledger.
    // A real provider request must not be made even with sufficient displayed funds.
    await assert.rejects(pay.pay("102", payload, "key-inflated-wallet"), {
      code: "PAYOUT_ELIGIBILITY_INCOMPLETE",
    });
    assert.equal(sends, 0);
    assert.equal(checks, 0);
    const [[rejected]] = await db.execute("SELECT COUNT(*) AS count FROM bbps_orders");
    assert.equal(Number(rejected.count), 0);
    const [[unchanged]] = await db.execute("SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id=102");
    assert.equal(unchanged.balance, "2000.00");

    // Synthetic settlement evidence in the disposable database only.
    async function seedProvenFunds(userId, provenPaise) {
      const [funding] = await db.execute(`INSERT INTO payment_transactions
        (request_id,idempotency_key,idempotency_payload_hash,user_id,scheme_id,scheme_version_id,gateway_code,
         requested_amount_paise,payable_amount_paise,wallet_credit_paise,status,charge_snapshot,calculation_snapshot,created_at)
        VALUES (?,?,?, ?,1,101,'SILVER_PG_5',200000,200000,200000,'SUCCESS','{}','{}','2020-01-01')`,
        [`fixture-funding-${userId}`, `fixture-funding-${userId}`, "b".repeat(64), userId]);
      const [fundingLedger] = await db.execute(`INSERT INTO wallet_ledger_entries
        (user_id,wallet_balance_type,entry_type,amount,balance_before,balance_after,payment_id,idempotency_key,reason)
        VALUES (?,'MAIN','CREDIT',2000,0,2000,?,?,'ADD_MONEY_SETTLEMENT')`,
        [userId, funding.insertId, `fixture-funding-ledger-${userId}`]);
      await db.execute(`INSERT INTO payout_eligibility_events
        (user_id,kind,ledger_entry_id,delta_paise,event_key,evidence_hash,proven_paise,policy_version)
        VALUES (?,'GRANT',?,?,?,?,?,'fixture')`,
        [userId, fundingLedger.insertId, provenPaise, `fixture-proof-${userId}`, (userId === "102" ? "c" : "d").repeat(64), provenPaise]);
    }
    await seedProvenFunds("102", 200000);

    // Let the transaction contend using different idempotency keys for one enquiry.
    const results = await Promise.allSettled([
      pay.pay("102", payload, "key-concurrent-1"),
      pay.pay("102", payload, "key-concurrent-2"),
    ]);
    t.diagnostic(
      JSON.stringify(
        results.map((r) =>
          r.status === "fulfilled" ? r.value.status : r.reason.code,
        ),
      ),
    );
    assert.ok(
      results.every((r) => r.status === "fulfilled"),
      "concurrent retries must recover the same order",
    );
    const approved = results.find((r) => r.status === "fulfilled");
    assert.ok(approved, "one payment reservation must succeed");
    const order = approved.value;
    assert.equal(order.status, "PENDING");
    assert.equal(sends, 1);
    const [[balance]] = await db.execute(
      "SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id=102",
    );
    assert.equal(balance.balance, "950.00");
    assert.equal(providerBalance, 198820n);
    const [[financials]] = await db.execute(
      "SELECT CAST(bill_paise AS CHAR) AS bill, CAST(charge_paise AS CHAR) AS charge, CAST(payable_paise AS CHAR) AS payable, CAST(provider_fee_paise AS CHAR) AS fee FROM bbps_orders WHERE request_id=?",
      [order.orderId],
    );
    assert.deepEqual(financials, { bill: "100000", charge: "5000", payable: "105000", fee: "1180" });
    const [[ledger]] = await db.execute(
      "SELECT COUNT(*) AS count,CAST(SUM(amount) AS CHAR) AS amount FROM wallet_ledger_entries WHERE bbps_order_id IS NOT NULL",
    );
    assert.equal(Number(ledger.count), 1);
    assert.equal(ledger.amount, "1050.00");
    const [[eligibility]] = await db.execute(
      "SELECT COUNT(*) AS count FROM payout_eligibility_events WHERE user_id=102 AND kind='MAIN_DEBIT'",
    );
    assert.equal(Number(eligibility.count), 1);
    const replay = await pay.pay("102", payload, "key-replay");
    assert.equal(replay.orderId, order.orderId);
    assert.equal(sends, 1);
    await assert.rejects(pay.readOrder("103", order.orderId), {
      statusCode: 404,
    });
    const [[before]] = await db.execute(
      "SELECT COUNT(*) AS count FROM coin_ledger_entries WHERE bbps_order_id IS NOT NULL",
    );
    assert.equal(Number(before.count), 0);
    // A subsequent status claim, not a repeat bill-pay, confirms the charge.
    status = {
      status: "SUCCESS",
      providerReference: "tx-fixture",
      providerOperatorReference: "bank-fixture",
    };
    await db.execute(
      "UPDATE bbps_orders SET next_status_at=UTC_TIMESTAMP(3) WHERE request_id=?",
      [order.orderId],
    );
    // Notifications must match the principal exactly, even if the wallet
    // debit (including scheme charges) or a one-paise difference is supplied.
    assert.equal(checks, 1);
    await pay.reconcileReference(order.orderId, 105000n);
    await pay.reconcileReference(order.orderId, 99999n);
    await pay.reconcileReference(randomUUID(), 100000n);
    assert.equal(checks, 1);

    // Race two notifications and the owner's refresh for the same claim.
    const first = pay.reconcileReference(order.orderId, 100000n);
    await Promise.all([
      first,
      pay.reconcileReference(order.orderId, 100000n),
      pay.readOrder("102", order.orderId, { refresh: true }),
    ]);
    await pay.reconcileReference(order.orderId, 100000n);
    assert.equal(checks, 2);
    const settled = await pay.readOrder("102", order.orderId);
    assert.equal(settled.status, "SUCCESS");
    assert.equal(settled.coinsCredited, "500.000000");
    assert.equal(settled.coinsEarned, "500.000000");
    assert.equal(settled.coinsClaimed, false);
    assert.equal(settled.coinsClaimable, true);
    const { createCoinsService } = await import("../src/modules/payments/coins/coins.service.js");
    const rewards = createCoinsService(db);
    const claimBody = { sourceType: "BBPS", requestId: order.orderId };
    const initialHistory = await rewards.history("102");
    assert.equal(initialHistory.totalCoinsBalance, "500.000000");
    assert.equal(initialHistory.items[0].status, "CREDITED");
    await assert.rejects(rewards.claim("103", claimBody, randomUUID()), { statusCode: 404 });
    const acknowledgements = await Promise.all([
      rewards.claim("102", claimBody, randomUUID()),
      rewards.claim("102", claimBody, randomUUID()),
    ]);
    assert.equal(acknowledgements.filter((result) => !result.alreadyClaimed).length, 1);
    assert.ok(acknowledgements.every((result) => result.totalCoinsBalance === "500.000000"));
    assert.equal(acknowledgements[0].ledgerEntryId, acknowledgements[1].ledgerEntryId);
    const claimed = await pay.readOrder("102", order.orderId);
    assert.equal(claimed.coinsClaimed, true);
    assert.equal(claimed.coinsClaimable, false);
    assert.equal((await rewards.history("102")).items[0].status, "CLAIMED");
    assert.equal((await rewards.history("103")).items.length, 0);
    await pay.readOrder("102", order.orderId, { refresh: true });
    const [[coins]] = await db.execute(
      "SELECT COUNT(*) AS count,CAST(SUM(coins) AS CHAR) AS coins FROM coin_ledger_entries WHERE bbps_order_id IS NOT NULL",
    );
    assert.equal(Number(coins.count), 1);
    assert.equal(coins.coins, "500.000000");
    assert.equal(providerBalance, 198820n);
    const [[finalWallet]] = await db.execute(
      "SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id=102",
    );
    assert.equal(finalWallet.balance, "950.00");
    assert.equal(sends, 1);
    // Derive a date around the fixture clock so the test works in later years.
    const today = new Date().toISOString().slice(0, 10);
    const query = {
      from: today,
      to: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
    };
    const reader = createCustomerReportsReader({
      db,
      gatewayCodes: ["SILVER_PG_5"],
    });
    const reports = await reader({ userId: "102", report: "all", query });
    assert.equal(reports.stats.total, 1);
    assert.equal(reports.rows[0].kind, "bbps");
    assert.equal(reports.rows[0].walletDelta, "-1050.00");
    assert.equal(
      (await reader({ userId: "103", report: "bbps", query })).stats.total,
      0,
    );
    const admin = createAdminReportsReader({
      db,
      gatewayCodes: ["SILVER_PG_5"],
    });
    assert.equal(
      (await admin({ report: "bbps", query })).rows[0].customerId,
      "102",
    );
    const { createCustomerDashboardReader } =
      await import("../src/modules/payments/shared/customerDashboard.js");
    const dashboard = createCustomerDashboardReader({
      db,
      gatewayCodes: ["SILVER_PG_5"],
      payinService: {
        async overview({ loadAdditional }) {
          return {
            balance: "950.00",
            settlementBalance: "0.00",
            transactions: [],
            additional: await loadAdditional(),
          };
        },
      },
    });
    const overview = await dashboard({ userId: "102" });
    // The dashboard counts all historical transactions, including the\n    // synthetic settled pay-in that proves the wallet funding and this BBPS order.\n    assert.equal(overview.transactionCount, "2");
    assert.equal(overview.coinsCredited, "500.000000");
    assert.equal(overview.categories[2], "1050.00");
    assert.equal(overview.transactions[0].kind, "bbps");

    // Provider-side insufficient funds is not a PayTeam precheck. A real debit
    // is recorded and an unverified failure stays pending.
    await seedProvenFunds("103", 105000);
    const { readPayoutEligibility } = await import("../src/modules/payments/payout/financial/payoutEligibility.js");
    async function readEligibility(mainPaise) {
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        await connection.execute("SELECT user_id FROM user_wallets WHERE user_id=103 FOR UPDATE");
        return await readPayoutEligibility(connection, "103", mainPaise);
      } finally {
        await connection.rollback();
        connection.release();
      }
    }
    const initialEligibility = await readEligibility(200000n);
    assert.equal(initialEligibility.complete, true);
    assert.equal(initialEligibility.available, 105000n);
    providerBalance = 101179n;
    status = { status: "UNKNOWN" };
    const otherQuote = await read.fetchBill("103", card);
    const other = await pay.pay("103", { ...card, enquiryId: otherQuote.enquiryId, amount: "1000.00", expectedCustomerPayable: "1050.00" }, "key-other-user");
    assert.equal(other.status, "PENDING");
    assert.equal(sends, 2);
    assert.equal(providerBalance, 101179n);
    await assert.rejects(pay.refundAdminOrder("101", other.orderId), { code: "BBPS_REFUND_NOT_ALLOWED" });
    await assert.rejects(pay.refundAdminOrder("101", order.orderId), { code: "BBPS_REFUND_NOT_ALLOWED" });
    const [[otherDebit]] = await db.execute("SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id=103");
    assert.equal(otherDebit.balance, "950.00");
    const consumed = await readEligibility(95000n);
    assert.equal(consumed.complete, true);
    assert.equal(consumed.available, 0n);

    // Internal synthetic *verified terminal* evidence; the real Inspay adapter
    // intentionally never emits FAILED until the provider contract is known.
    status = { status: "FAILED", orderId: other.orderId, amountPaise: 100000n, evidenceReference: "fixture-final-failure" };
    await db.execute("UPDATE bbps_orders SET next_status_at=UTC_TIMESTAMP(3) WHERE request_id=?", [other.orderId]);
    assert.equal((await pay.refreshAdminOrder(other.orderId)).status, "FAILED");
    await assert.rejects(pay.refundAdminOrder("103", other.orderId), { statusCode: 403 });
    const refunds = await Promise.all([
      pay.refundAdminOrder("101", other.orderId),
      pay.refundAdminOrder("101", other.orderId),
    ]);
    assert.ok(refunds.every(result => result.status === "REFUNDED"));
    const [[otherBalance]] = await db.execute("SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id=103");
    assert.equal(otherBalance.balance, "2000.00");
    const [[refundLedger]] = await db.execute(`SELECT COUNT(*) AS count, CAST(SUM(l.amount) AS CHAR) AS amount
      FROM wallet_ledger_entries l JOIN bbps_orders b ON b.id=l.bbps_order_id
      WHERE b.request_id=? AND l.reason='BBPS_REFUND'`, [other.orderId]);
    assert.equal(Number(refundLedger.count), 1);
    assert.equal(refundLedger.amount, "1050.00");
    const [[proof]] = await db.execute(`SELECT CAST(e.delta_paise AS CHAR) AS restored, CAST(b.refunded_by AS CHAR) AS adminId
      FROM payout_eligibility_events e JOIN wallet_ledger_entries l ON l.id=e.ledger_entry_id
      JOIN bbps_orders b ON b.id=l.bbps_order_id WHERE b.request_id=? AND e.kind='BBPS_REFUND'`, [other.orderId]);
    assert.deepEqual(proof, { restored: "105000", adminId: "101" });
    const restored = await readEligibility(200000n);
    assert.equal(restored.complete, true);
    assert.equal(restored.available, 105000n);
    const failedReport = await reader({ userId: "103", report: "all", query });
    assert.equal(failedReport.rows[0].rawStatus, "REFUNDED");
    assert.equal(failedReport.rows[0].customerPayable, "1050.00");
    assert.equal(failedReport.rows[0].status, "FAILED");
    assert.equal(Number(failedReport.rows[0].walletDelta), 0);
    assert.equal((await pay.readOrder("103", other.orderId)).status, "REFUNDED");
    assert.equal(sends, 2);
  },
);

