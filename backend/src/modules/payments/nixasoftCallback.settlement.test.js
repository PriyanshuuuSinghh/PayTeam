import test from "node:test";
import assert from "node:assert/strict";
import { createMysqlPaymentRepository } from "./mysqlPayment.repository.js";

const REQUEST_ID = "request-12345678";

function input(overrides = {}) {
  return {
    requestId: REQUEST_ID, gatewayCode: "SILVER_PG_5", orderId: "provider-order-1",
    amountPaise: "10800", status: "SUCCESS", authenticationVerified: true,
    fingerprint: "a".repeat(64), payload: { status: "SUCCESS", requestId: REQUEST_ID },
    utr: "UTR-1", paymentMethod: "DEBIT_CARD", ...overrides,
  };
}

function createSettlementDb({ payment = {}, balance = "0.00", failOnSql = null } = {}) {
  const state = {
    payment: {
      id: 7, user_id: 52, request_id: REQUEST_ID, gateway_code: "SILVER_PG_5",
      provider_order_id: "provider-order-1", payable_amount_paise: "10800",
      wallet_credit_paise: "10000", cashback_paise: "200", reward_points: "20", status: "PENDING", ...payment,
    },
    balance,
    fingerprints: [],
    ledger: [],
    rewards: [],
    stateEvents: [],
  };
  const calls = [];
  let tail = Promise.resolve();
  let releaseLock = null;
  let snapshot = null;
  let insertId = 0;
  async function lock() {
    let release;
    const next = new Promise((resolve) => { release = resolve; });
    const previous = tail;
    tail = next;
    await previous;
    return release;
  }
  const execute = async (sql, values = []) => {
    calls.push({ sql, values });
    if (failOnSql && sql.includes(failOnSql)) throw Object.assign(new Error("simulated database failure"), { code: "ER_LOCK_DEADLOCK" });
    if (sql.includes("FROM payment_transactions WHERE request_id = ? FOR UPDATE")) {
      return state.payment && String(state.payment.request_id) === String(values[0]) ? [[{ ...state.payment }], []] : [[], []];
    }
    if (sql.includes("FROM payment_callback_events WHERE gateway_code = ?")) {
      return state.fingerprints.includes(values[1]) ? [[{ id: 1 }], []] : [[], []];
    }
    if (sql.startsWith("INSERT INTO payment_callback_events")) {
      state.fingerprints.push(values[2]);
      return [{ insertId: ++insertId }, []];
    }
    if (sql.includes("FROM user_wallets WHERE user_id = ? FOR UPDATE")) {
      return [[{ mainbalance: state.balance }], []];
    }
    if (sql.startsWith("INSERT INTO wallet_ledger_entries")) {
      state.ledger.push({ entryType: sql.includes("'CASHBACK'") ? "CASHBACK" : "CREDIT", values });
      return [{ insertId: ++insertId }, []];
    }
    if (sql.startsWith("INSERT INTO reward_ledger_entries")) {
      state.rewards.push(values);
      return [{ insertId: ++insertId }, []];
    }
    if (sql.startsWith("UPDATE user_wallets SET mainbalance")) {
      state.balance = String(values[0]);
      return [{ affectedRows: 1 }, []];
    }
    if (sql.includes("SET status = 'SUCCESS'")) {
      state.payment.status = "SUCCESS";
      state.payment.utr = values[0];
      state.payment.payment_method = values[1];
      return [{ affectedRows: 1 }, []];
    }
    if (sql.startsWith("UPDATE payment_transactions SET status = ?")) {
      state.payment.status = String(values[0]);
      return [{ affectedRows: 1 }, []];
    }
    if (sql.startsWith("INSERT INTO payment_state_events")) {
      state.stateEvents.push(values);
      return [{ insertId: ++insertId }, []];
    }
    throw Object.assign(new Error(`unexpected SQL in fake settlement database: ${sql}`), { code: "ER_PARSE_ERROR" });
  }
  return {
    state,
    calls,
    async execute(sql, values) { return execute(sql, values); },
    async getConnection() {
      return {
        execute,
        async beginTransaction() { releaseLock = await lock(); snapshot = structuredClone(state); calls.push("begin"); },
        async commit() { calls.push("commit"); releaseLock(); },
        async rollback() { calls.push("rollback"); state.payment = snapshot.payment; state.balance = snapshot.balance; state.fingerprints = snapshot.fingerprints; state.ledger = snapshot.ledger; state.rewards = snapshot.rewards; state.stateEvents = snapshot.stateEvents; releaseLock(); },
        release() { calls.push("release"); },
      };
    },
  };
}

test("authenticated SUCCESS settles wallet, separate ledger entries, points and state history in one transaction", async () => {
  const db = createSettlementDb();
  const repository = createMysqlPaymentRepository(db);
  const result = await repository.processAddMoneyCallbackAtomically(input());
  assert.equal(result.credited, true);
  assert.equal(result.status, "SUCCESS");
  assert.equal(result.balanceAfterPaise, "10200");
  assert.equal(db.calls.filter((call) => call === "begin").length, 1);
  assert.equal(db.calls.filter((call) => call === "commit").length, 1);
  assert.equal(db.calls.some((call) => call.sql?.includes("payment_transactions WHERE request_id = ? FOR UPDATE")), true);
  assert.equal(db.calls.some((call) => call.sql?.includes("user_wallets WHERE user_id = ? FOR UPDATE")), true);

  const principal = db.state.ledger.find((entry) => entry.entryType === "CREDIT");
  const cashback = db.state.ledger.find((entry) => entry.entryType === "CASHBACK");
  assert.equal(principal.values[1], "100.00");
  assert.equal(principal.values[2], "0.00");
  assert.equal(principal.values[3], "100.00");
  assert.equal(cashback.values[1], "2.00");
  assert.equal(cashback.values[2], "100.00");
  assert.equal(cashback.values[3], "102.00");
  assert.equal(db.state.rewards.length, 1);
  assert.equal(db.state.rewards[0][2], "20");
  assert.equal(db.state.balance, "102.00");
  assert.equal(db.state.payment.status, "SUCCESS");
  assert.equal(db.state.stateEvents.length, 1);
  assert.equal(db.state.stateEvents[0][1], "PENDING");
});

test("zero cashback and zero points produce no cashback or reward ledger rows", async () => {
  const db = createSettlementDb({ payment: { cashback_paise: "0", reward_points: "0" } });
  const repository = createMysqlPaymentRepository(db);
  const result = await repository.processAddMoneyCallbackAtomically(input());
  assert.equal(result.cashbackPaise, "0");
  assert.equal(result.rewardPoints, "0");
  assert.equal(db.state.ledger.length, 1);
  assert.equal(db.state.rewards.length, 0);
  assert.equal(db.state.balance, "100.00");
});

test("duplicate callback fingerprint is reported without a second credit", async () => {
  const db = createSettlementDb();
  const repository = createMysqlPaymentRepository(db);
  const first = await repository.processAddMoneyCallbackAtomically(input());
  const second = await repository.processAddMoneyCallbackAtomically(input());
  assert.equal(first.credited, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.credited, undefined);
  assert.equal(db.state.ledger.length, 2);
  assert.equal(db.state.balance, "102.00");
  assert.equal(db.calls.filter((call) => call === "commit").length, 2);
});

test("concurrent callbacks with different fingerprints credit at most once", async () => {
  const db = createSettlementDb();
  const repository = createMysqlPaymentRepository(db);
  const results = await Promise.allSettled([
    repository.processAddMoneyCallbackAtomically(input()),
    repository.processAddMoneyCallbackAtomically(input({ fingerprint: "b".repeat(64) })),
  ]);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, "PAYMENT_ALREADY_SETTLED");
  assert.equal(db.state.ledger.length, 2);
  assert.equal(db.state.balance, "102.00");
});

test("invalid callback amount or order rolls back before any wallet write", async () => {
  for (const badInput of [input({ amountPaise: "10799" }), input({ orderId: "other-order" })]) {
    const db = createSettlementDb();
    const repository = createMysqlPaymentRepository(db);
    await assert.rejects(repository.processAddMoneyCallbackAtomically(badInput), { code: "PAYMENT_CALLBACK_MISMATCH" });
    assert.equal(db.calls.includes("rollback"), true);
    assert.equal(db.calls.includes("commit"), false);
    assert.equal(db.state.ledger.length, 0);
    assert.equal(db.state.balance, "0.00");
  }
});

test("callback with authentication not verified is rejected before any database access", async () => {
  const db = createSettlementDb();
  const repository = createMysqlPaymentRepository(db);
  await assert.rejects(repository.processAddMoneyCallbackAtomically(input({ authenticationVerified: false })), { code: "PAYMENT_CALLBACK_UNAUTHENTICATED" });
  assert.equal(db.calls.length, 0);
});

test("database failure during posting rolls back every financial write", async () => {
  const db = createSettlementDb({ failOnSql: "INSERT INTO reward_ledger_entries" });
  const repository = createMysqlPaymentRepository(db);
  await assert.rejects(repository.processAddMoneyCallbackAtomically(input()), { code: "PAYMENT_CAPABILITY_UNAVAILABLE" });
  assert.equal(db.calls.includes("rollback"), true);
  assert.equal(db.calls.includes("commit"), false);
  assert.equal(db.state.ledger.length, 0);
  assert.equal(db.state.rewards.length, 0);
  assert.equal(db.state.fingerprints.length, 0);
  assert.equal(db.state.balance, "0.00");
  assert.equal(db.state.payment.status, "PENDING");
});

test("pending and failed callbacks change state without posting money", async () => {
  for (const status of ["PENDING", "FAILED"]) {
    const db = createSettlementDb();
    const repository = createMysqlPaymentRepository(db);
    const result = await repository.processAddMoneyCallbackAtomically(input({ status }));
    assert.equal(result.credited, false);
    assert.equal(result.status, status);
    assert.equal(db.state.ledger.length, 0);
    assert.equal(db.state.rewards.length, 0);
    assert.equal(db.state.balance, "0.00");
    assert.equal(db.state.payment.status, status);
  }
});
