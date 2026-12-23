import assert from "node:assert/strict";
import test from "node:test";
import { dashboardQueryParts, getDashboardSummary } from "../src/modules/admin/dashboard/dashboard.service.js";

// A fake database returns the named aggregate fields in a single response.
function mockBatch(parts, onExecute = () => {}) {
  return {
    async execute(sql, params) {
      onExecute(sql, params);
      const row = {};
      let offset = 0;
      for (const part of dashboardQueryParts) {
        assert.ok(sql.includes(`(${part.sql}) AS ${part.key}`));
        const values = part.daily ? params.slice(offset, offset += 2) : [];
        const [[aggregate]] = await parts.execute(part.sql, values);
        for (const column of part.columns) row[`${part.key}_${column}`] = aggregate[column];
      }
      assert.equal(offset, params.length);
      return [[row]];
    },
  };
}

test("dashboard uses scoped customer, wallet and funded payout queries", async () => {
  const queries = [];
  const roundTrips = [];
  const db = mockBatch({
    async execute(sql, params = []) {
      queries.push({ sql, params });
      if (sql.includes("LEFT JOIN user_wallets")) return [[{
        total_balance: "175.00", main_balance: "100.00", pg_balance: "50.00",
        qr_balance: "20.00", settlement_balance: "5.00", locked_amount: "10.00",
        missing_wallets: 0,
      }]];
      if (sql.includes("FROM payouts p")) return [[{
        total: 5, successful: 1, failed: 1, cancelled: 1, unresolved: 2, reconciliation_required: 1,
        volume_paise: "3000",
      }]];
      if (sql.includes("FROM wallet_ledger_entries le")) return [[{
        credits: "10.00", debits: "4.00", adjustments: "0.00",
      }]];
      if (sql.includes("FROM payment_transactions")) return [[{
        total: 6, successful: 1, failed: 1, reversed: 1, unresolved: 3, reconciliation_required: 2,
        volume_paise: "1000",
      }]];
      if (sql.includes("FROM bbps_orders")) return [[{
        total: 4, successful: 1, failed: 1, refunded: 1, unresolved: 1, volume_paise: "2000",
      }]];
      if (sql.includes("FROM kyc_cases kc")) return [[{
        pending: 3, under_review: 2,
      }]];
      if (sql.includes("FROM users u")) return [[{ total: 10, active: 8 }]];
      throw new Error("Unexpected query: " + sql);
    },
  }, (sql, params) => roundTrips.push({ sql, params }));

  // 2026-12-21 06:30 UTC = 2026-12-21 12:00 IST.
  const result = await getDashboardSummary({
    now: Date.UTC(2026, 11, 21, 6, 30) / 1000,
    db,
  });

  assert.deepEqual(result.customers, { total: 10, active: 8 });
  assert.equal(result.window.date, "2026-12-21");
  assert.equal(result.wallet.totalBalance, "175.00");
  assert.equal(result.wallet.balances.locked, "10.00");
  assert.equal(result.wallet.today.credits, "10.00");
  assert.equal(result.transactions.total, 15);
  assert.equal(result.transactions.successful, 3);
  assert.equal(result.transactions.failedPayments, 4);
  assert.equal(result.transactions.unresolved, 6);
  assert.equal(result.transactions.volumePaise, "6000");
  assert.equal(result.transactions.successRate, 37.5);
  assert.equal(result.transactions.cancelled, 1);
  assert.equal(result.transactions.refunded, 1);
  assert.equal(result.transactions.reversed, 1);
  assert.equal(result.transactions.reconciliationRequired, 3);
  assert.equal(result.transactions.total, result.transactions.successful +
    result.transactions.failedPayments + result.transactions.reversed +
    result.transactions.cancelled + result.transactions.unresolved);
  assert.deepEqual(result.transactions.services.map(s => s.successRate), [33.33, 33.33, 50]);
  assert.equal(result.wallet.today.walletBalanceType, "MAIN");
  assert.match(result.wallet.today.creditsBasis, /payout releases/);
  assert.match(result.wallet.today.debitsBasis, /payout holds/);
  assert.match(result.wallet.today.adjustmentsBasis, /not signed/);
  assert.deepEqual([result.kyc.pending, result.kyc.underReview], [3, 2]);

  const walletMovement = queries.find(({ sql }) => sql.includes("FROM wallet_ledger_entries le\n     JOIN users u"));
  assert.match(walletMovement.sql, /JOIN users u ON u\.id = le\.user_id/);
  assert.match(walletMovement.sql, /r\.slug = 'US'/);
  assert.match(walletMovement.sql, /le\.wallet_balance_type = 'MAIN'/);
  const dmt = queries.find(({ sql }) => sql.includes("FROM payouts p"));
  assert.match(dmt.sql, /EXISTS\s*\(/);
  assert.match(dmt.sql, /p\.beneficiary_gateway = 'PAYTEAM_LOCAL_BANK'/);
  assert.match(dmt.sql, /FROM dmt_payout_dispatch_details d/);
  assert.match(dmt.sql, /d\.payout_id = p\.id AND d\.user_id = p\.user_id/);
  assert.doesNotMatch(dmt.sql, /payout_beneficiaries|dmt_dev_unfunded_payouts|state = 'HELD'/);
  assert.match(dmt.sql, /le\.payout_id = p\.id/);
  assert.match(dmt.sql, /le\.entry_type = 'DEBIT'/);
  assert.match(dmt.sql, /le\.wallet_balance_type = 'MAIN'/);
  assert.match(dmt.sql, /le\.reason = 'PAYOUT_DEBIT'/);
  assert.match(dmt.sql, /le\.amount \* 100 = p\.total_debit_paise/);
  assert.match(dmt.sql, /status = 'CANCELLED' AND reconciliation_required = 0/);
  for (const { sql } of queries.filter(({sql}) =>
    sql.includes("FROM payouts p") || sql.includes("FROM payment_transactions"))) {
    for (const status of ["SUCCESS", "FAILED"]) {
      assert.ok(sql.includes(`status = '${status}' AND reconciliation_required = 0`));
    }
    assert.match(sql, /OR reconciliation_required = 1 THEN 1 END\) AS unresolved/);
  }
  const bbps = queries.find(({ sql }) => sql.includes("FROM bbps_orders"));
  assert.match(bbps.sql, /status = 'FAILED'/);
  assert.match(bbps.sql, /status = 'REFUNDED'/);
  for (const { params } of queries.filter(({sql}) => sql.includes("FROM_UNIXTIME"))) {
    assert.deepEqual(params, [result.window.start, result.window.end]);
  }
  const kyc = queries.find(({ sql }) => sql.includes("FROM kyc_cases kc"));
  assert.match(kyc.sql, /kc\.status = 'submitted'/);
  assert.doesNotMatch(kyc.sql, /IN \('pending', 'submitted'\)/);
  assert.equal(queries.length, 7);
  assert.equal(roundTrips.length, 1);
  assert.equal((roundTrips[0].sql.match(/CROSS JOIN/g) || []).length, 6);
  assert.deepEqual(roundTrips[0].params,
    Array.from({ length: 4 }, () => [result.window.start, result.window.end]).flat());

});

test("dashboard rate is null for unresolved or cancelled-only attempts; BBPS-only success counts", async () => {
  let bbpsSuccess = false;
  const db = mockBatch({
    async execute(sql) {
      if (sql.includes("FROM payment_transactions")) return [[{
        total: 1, unresolved: 1, reconciliation_required: 1, volume_paise: "9007199254740993",
      }]];
      if (sql.includes("FROM bbps_orders")) return [[{
        total: 1, successful: Number(bbpsSuccess), unresolved: Number(!bbpsSuccess),
        volume_paise: "100",
      }]];
      if (sql.includes("FROM payouts p")) return [[{
        total: 1, cancelled: 1, volume_paise: "200",
      }]];
      if (sql.includes("LEFT JOIN user_wallets")) return [[{ missing_wallets: 1 }]];
      return [[{}]];
    },
  });
  const first = await getDashboardSummary({ db });
  assert.equal(first.transactions.successRate, null);
  assert.equal(first.transactions.failedPayments, 0);
  assert.equal(first.transactions.cancelled, 1);
  assert.equal(first.transactions.volumePaise, "9007199254741293");
  assert.equal(first.wallet.totalBalance, null);
  for (const service of first.transactions.services) assert.equal(service.successRate, null);
  bbpsSuccess = true;
  const second = await getDashboardSummary({ db });
  assert.equal(second.transactions.successRate, 100);
  assert.equal(second.transactions.services[1].successRate, 100);
});

// Execute the actual aggregate SQL against isolated ledger/status fixtures.
// Node 20 (the project's minimum) does not ship node:sqlite, so the portable
// contract tests above still run there. No payment writes or live DB access.
let DatabaseSync;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch (error) {
  if (error.code !== "ERR_UNKNOWN_BUILTIN_MODULE") throw error;
}
test("dashboard SQL classifies funded DMT lifecycle, flagged outcomes and BBPS refunds",
  { skip: !DatabaseSync && "requires Node with built-in node:sqlite" }, async () => {
    const fixture = new DatabaseSync(":memory:");
    try {
      fixture.function("FROM_UNIXTIME", value => value);
      fixture.exec(`
        CREATE TABLE payment_transactions (status TEXT, reconciliation_required INTEGER,
          payable_amount_paise INTEGER, initiated_at INTEGER);
        CREATE TABLE bbps_orders (status TEXT, payable_paise INTEGER, created_at INTEGER);
        CREATE TABLE payouts (id INTEGER, user_id INTEGER, status TEXT,
          reconciliation_required INTEGER, amount_paise INTEGER, total_debit_paise INTEGER,
          beneficiary_gateway TEXT, created_at INTEGER);
        CREATE TABLE dmt_payout_dispatch_details (payout_id INTEGER, user_id INTEGER);
        CREATE TABLE wallet_ledger_entries (payout_id INTEGER, user_id INTEGER,
          wallet_balance_type TEXT, entry_type TEXT, reason TEXT, amount NUMERIC,
          created_at INTEGER);
        CREATE TABLE users (id INTEGER, role_id INTEGER, status TEXT);
        CREATE TABLE roles (id INTEGER, slug TEXT);
        CREATE TABLE user_wallets (user_id INTEGER, mainbalance NUMERIC,
          pgbalance NUMERIC, qrbalance NUMERIC, settlementwallet NUMERIC, lockamount NUMERIC);
        CREATE TABLE kyc_cases (user_id INTEGER, status TEXT);
        INSERT INTO user_wallets VALUES (1,100,20,5,0,0);
        INSERT INTO kyc_cases VALUES (1,'submitted');
        INSERT INTO roles VALUES (1,'US'), (2,'AD');
        INSERT INTO users VALUES (1,1,'active'), (2,2,'active');
      `);
      const now = Date.UTC(2026, 11, 21, 6, 30) / 1000;
      const start = Date.UTC(2026, 11, 20, 18, 30) / 1000;
      const end = start + 86400;
      const add = fixture.prepare("INSERT INTO payment_transactions VALUES (?,?,100,?)");
      for (const [status, flag] of [
        ["SUCCESS",0], ["FAILED",0], ["REVERSED",0], ["INITIATED",0],
        ["PENDING",1], ["FAILED",1], ["SUCCESS",1], ["REVERSED",1],
      ]) add.run(status, flag, start);
      add.run("SUCCESS",0,end);
      add.run("SUCCESS",0,start-1);
      const bbps = fixture.prepare("INSERT INTO bbps_orders VALUES (?,200,?)");
      for (const status of ["SUCCESS","FAILED","REFUNDED","PENDING"]) bbps.run(status,start);
      bbps.run("SUCCESS",end);

      const payout = fixture.prepare("INSERT INTO payouts VALUES (?,1,?,?,300,400,?,?)");
      const dispatch = fixture.prepare("INSERT INTO dmt_payout_dispatch_details VALUES (?,?)");
      const ledger = fixture.prepare("INSERT INTO wallet_ledger_entries VALUES (?,?,?,?,?,?,?)");
      for (const [i, status, flag] of [
        [1,"PENDING",0], [2,"UNKNOWN",1], [3,"SUCCESS",0], [4,"FAILED",0],
        [5,"CANCELLED",0], [6,"FAILED",1], [7,"SUCCESS",1], [8,"CANCELLED",1],
      ]) {
        payout.run(i,status,flag,"PAYTEAM_LOCAL_BANK",start);
        dispatch.run(i,1);
        ledger.run(i,1,"MAIN","DEBIT","PAYOUT_DEBIT",4,start);
        if (status === "FAILED" || status === "CANCELLED")
          ledger.run(i,1,"MAIN","CREDIT","PAYOUT_RELEASE",4,start);
      }
      // Duplicate evidence must not multiply the aggregate.
      ledger.run(3,1,"MAIN","DEBIT","PAYOUT_DEBIT",4,start);
      for (const i of [9,10,11,12,13,14,15]) {
        payout.run(i,"SUCCESS",0,i === 13 ? "OTHER" : "PAYTEAM_LOCAL_BANK",i === 14 ? end : start);
        if (i !== 9) dispatch.run(i,i === 15 ? 2 : 1);
        if (i !== 10) ledger.run(i,i === 12 ? 2 : 1,"MAIN","DEBIT",
          i === 11 ? "OTHER_DEBIT" : "PAYOUT_DEBIT",4,start);
      }
      payout.run(16,"SUCCESS",0,"PAYTEAM_LOCAL_BANK",start);
      dispatch.run(16,1);
      ledger.run(16,1,"MAIN","DEBIT","PAYOUT_DEBIT",3,start);
      // MAIN-only, customer-only, half-open movement cohort.
      ledger.run(null,1,"MAIN","ADJUSTMENT","ADJUSTMENT",2,start);
      ledger.run(null,1,"MAIN","CASHBACK","CASHBACK",1,start);
      ledger.run(null,1,"MAIN","REVERSAL","REVERSAL",1,start);
      ledger.run(null,1,"PG","CREDIT","OTHER",1000,start);
      ledger.run(null,2,"MAIN","CREDIT","OTHER",1000,start);
      ledger.run(null,1,"MAIN","CREDIT","OTHER",1000,end);
      let reads = 0;
      const db = {
        async execute(sql, params = []) {
          reads++;
          return [[fixture.prepare(sql).get(...params)]];
        },
      };
      const result = await getDashboardSummary({ now, db });
      assert.equal(reads, 1);
      assert.deepEqual(result.customers, { total: 1, active: 1 });
      assert.equal(Number(result.wallet.totalBalance), 125);
      assert.equal(result.kyc.pending, 1);
      const [addMoney, bills, dmt] = result.transactions.services;
      assert.deepEqual([addMoney.total,addMoney.successful,addMoney.failed,
        addMoney.reversed,addMoney.unresolved,addMoney.reconciliationRequired], [8,1,1,1,5,4]);
      assert.deepEqual([bills.total,bills.successful,bills.failed,bills.refunded,bills.unresolved], [4,1,1,1,1]);
      assert.deepEqual([dmt.total,dmt.successful,dmt.failed,dmt.cancelled,
        dmt.unresolved,dmt.reconciliationRequired], [8,1,1,1,5,4]);
      assert.equal(dmt.volumePaise,"2400");
      assert.equal(result.transactions.total,20);
      assert.equal(result.transactions.failedPayments,4);
      assert.equal(result.transactions.unresolved,11);
      assert.equal(result.transactions.reconciliationRequired,8);
      assert.equal(result.transactions.successRate,37.5);
      assert.equal(result.transactions.volumePaise,"4000");
      assert.equal(Number(result.wallet.today.credits),17);
      assert.equal(Number(result.wallet.today.adjustments),2);
      assert.equal(Number(result.wallet.today.debits),60);
    } finally {
      fixture.close();
    }
  });

test("a failed batch propagates the real database error, never a partial summary", async () => {
  const failure = new Error("simulated database unavailable");
  let attempts = 0;
  await assert.rejects(getDashboardSummary({ db: { async execute() {
    attempts++;
    throw failure;
  } } }), error => error === failure);
  assert.equal(attempts, 1);
});
