import assert from "node:assert/strict";
import { test } from "node:test";
import { createBbpsPaymentService } from "../src/modules/payments/credit-card-bill-2/bbpsPayment.service.js";
import {
  createBbpsOrdersRepository,
  availableMain,
} from "../src/modules/payments/credit-card-bill-2/bbpsOrders.repository.js";
import { createBbpsStatusWorker } from "../src/modules/payments/credit-card-bill-2/bbpsStatusWorker.js";
import { readBbpsPaymentPolicy, bbpsPaymentAvailable } from "../src/modules/payments/credit-card-bill-2/bbpsPaymentPolicy.js";
import { bindBbpsCard } from "../src/modules/payments/credit-card-bill-2/bbps.service.js";
import { quoteCreditCardBill } from "../src/modules/payments/credit-card-bill-2/bbpsPricing.js";
import { createInspayClient } from "../src/modules/payments/credit-card-bill-2/inspay.client.js";
import { hashIdempotencyPayload } from "../src/modules/payments/paymentIdempotency.js";

const secret = "a".repeat(64);
const enquiryId = "12345678-1234-4123-8123-123456789abc";
const orderId = "12345678-1234-4123-8123-123456789def";
const body = { enquiryId, opcode: "TEST", mobile: "9999999999", card: "0012", amount: "10000.00", expectedCustomerPayable: "10100.00" };
const pricing = {
  charge: { type: "percentage", value: "1" },
  cashback: { type: "disabled" },
  commission: { type: "disabled" },
  instantCharge: null,
  coinsMultiplier: "0.5",
};
const configuration = {
  schemeId: "3",
  versionId: "5",
  operatorId: "6",
  pricing,
};
const snapshot = (amount = "10000") => ({
  ownerId: "10",
  binding: bindBbpsCard(secret, "10", body),
  opcode: "TEST",
  fetchId: "fetch-1",
  schemeId: "3",
  versionId: "5",
  operatorId: "6",
  quote: quoteCreditCardBill(amount, pricing),
  outstandingPaise: quoteCreditCardBill(amount, pricing).billPaise,
  pricing,
  fetchedAt: 1000,
  expiresAt: new Date(301000).toISOString(),
});
const env = {
  BBPS_READ_ENABLED: "true",
  BBPS_PAYMENT_ENABLED: "true",
  BBPS_STATUS_ENABLED: "true",
  BBPS_PAYMENT_CONTRACT_CONFIRMED: "true",
  BBPS_MIN_BILL_AMOUNT: "100",
  BBPS_MAX_BILL_AMOUNT: "50000",
  BBPS_PROVIDER_FETCH_VALIDITY_SECONDS: "120",
  BBPS_FETCH_BINDING_SECRET: secret,
  INSPAY_USERNAME: "mock",
  INSPAY_TOKEN: "mock",
};
const success = {
  status: "SUCCESS",
  providerReference: "tx-1",
  providerOperatorReference: "bank-1",
};
const makeRow = (s = snapshot()) => ({
  id: "1",
  user_id: "10",
  request_id: orderId,
  status: "PENDING",
  bill_paise: s.quote.billPaise,
  charge_paise: s.quote.serviceChargePaise,
  payable_paise: s.quote.customerPayablePaise,
  coins_earned: s.quote.coinsEarned,
  created_at: "2026-12-17T00:00:00Z",
  completed_at: null,
});

function serviceFixture({
  s = snapshot(),
  outcome = { status: "UNKNOWN" },
  wallet = 2000000n,
  payError = false,
  reserveError = false,
  concurrentDebit = false,
  concurrentSettlement = false,
  clock = 2000,
  policy = () => ({ minimum: 100n, maximum: 10000000n, fetchSeconds: 120 }),
  paymentEnv = env,
} = {}) {
  const calls = [];
  let row,
    statusClaimed = false;
  const repository = {
    async findReplay(userId, key, enquiry) {
      calls.push("replay");
      return userId === "10" &&
        (row?.idempotency_key === key || row?.enquiry_id === enquiry)
        ? row
        : null;
    },
    async availableWallet() {
      calls.push("wallet");
      if (concurrentDebit) {
        row = {
          ...makeRow(s),
          idempotency_key: "test-key-1",
          enquiry_id: enquiryId,
          idempotency_payload_hash: hashIdempotencyPayload({
            enquiryId,
            binding: s.binding,
            amount: body.amount,
            expectedPayable: body.expectedCustomerPayable,
          }),
        };
        return 0n;
      }
      return wallet;
    },
    async reserve(details) {
      calls.push("reserve");
      if (row) return { created: false, order: row };
      if (reserveError) throw new Error("reserve failed");
      if (row) return { created: false, order: row };
      row = {
        ...makeRow(details.snapshot),
        idempotency_key: details.idempotencyKey,
        enquiry_id: details.enquiryId,
        idempotency_payload_hash: details.payloadHash,
      };
      calls.push("commit");
      return { created: true, order: row };
    },
    async claimStatus() {
      if (statusClaimed) return false;
      statusClaimed = true;
      calls.push("claim");
      return true;
    },
    async settleSuccess(id, response) {
      assert.equal(id, orderId);
      calls.push("settle");
      row = {
        ...row,
        status: "SUCCESS",
        provider_reference: response.providerReference,
        provider_operator_reference: response.providerOperatorReference,
      };
      return row;
    },
    async getOrder(id, ref) {
      return id === "10" && ref === orderId ? row : null;
    },
    async dueOrders() {
      return row?.status === "PENDING" ? [row] : [];
    },
  };
  const client = {
    async getBalancePaise() {
      calls.push("providerBalance");
      throw new Error("Payment initiation must not query merchant balance");
    },
    async submitBillPayment(payload) {
      assert.ok(row, "order must already be committed");
      assert.equal(payload.card, "0012");
      assert.equal(payload.fetch_id, "fetch-1");
      assert.equal(
        payload.amount,
        (Number(row.bill_paise) / 100).toFixed(2),
      );
      calls.push("submit");
      if (concurrentSettlement) {
        statusClaimed = true;
        row = { ...row, status: "SUCCESS", provider_reference: "tx-1",
          provider_operator_reference: "bank-1" };
      }
      if (payError) throw new Error("timeout");
    },
    async getOrderStatus(input) {
      assert.deepEqual(input, {
        orderid: orderId,
        amountPaise: BigInt(row.bill_paise),
      });
      calls.push("status");
      return outcome;
    },
  };
  const service = createBbpsPaymentService({
    repository,
    client,
    env: paymentEnv,
    catalogue: {
      async requireOperator() {
        calls.push("operator");
      },
    },
    getRedisClient: async () => ({
      async get() {
        calls.push("redis");
        return JSON.stringify(s);
      },
    }),
    keyPrefix: "test",
    requestId: () => orderId,
    now: () => clock,
    readPolicy: policy,
  });
  return {
    service,
    calls,
    repository,
    client,
    resetStatus: () => {
      statusClaimed = false;
    },
  };
}

test("payment policy requires every explicit opt-in and valid provider configuration", async () => {
  for (const overrides of [
    { BBPS_READ_ENABLED: "false" },
    { BBPS_PAYMENT_ENABLED: "false" },
    { BBPS_STATUS_ENABLED: "false" },
    { BBPS_PAYMENT_CONTRACT_CONFIRMED: "false" },
    { BBPS_MIN_BILL_AMOUNT: "99.99" },
    { BBPS_MAX_BILL_AMOUNT: "50000.01" },
    { BBPS_MIN_BILL_AMOUNT: "200", BBPS_MAX_BILL_AMOUNT: "100" },
    { BBPS_PROVIDER_FETCH_VALIDITY_SECONDS: "0" },
    { BBPS_FETCH_BINDING_SECRET: "" },
    { INSPAY_USERNAME: "" },
    { INSPAY_TOKEN: "" },
  ]) {
    assert.throws(() => readBbpsPaymentPolicy({ ...env, ...overrides }), {
      code: "BBPS_PAYMENT_DISABLED",
    });
  }
  const f = serviceFixture({
    policy: readBbpsPaymentPolicy,
    paymentEnv: { ...env, BBPS_PAYMENT_ENABLED: "false" },
  });
  await assert.rejects(f.service.pay("10", body, "test-key-1"), {
    code: "BBPS_PAYMENT_DISABLED",
  });
  assert.deepEqual(f.calls, ["replay"]);
});

test("explicitly enabled configuration permits mock dispatch only inside configured bounds", async () => {
  assert.deepEqual(readBbpsPaymentPolicy(env), {
    minimum: 10000n, maximum: 5000000n, fetchSeconds: 120,
  });
  assert.equal(readBbpsPaymentPolicy({
    ...env, BBPS_PROVIDER_FETCH_VALIDITY_SECONDS: "600",
  }).fetchSeconds, 300);
  assert.equal(bbpsPaymentAvailable(env, 9999n), false);
  assert.equal(bbpsPaymentAvailable(env, 10000n), true);
  assert.equal(bbpsPaymentAvailable(env, 5000000n), true);
  assert.equal(bbpsPaymentAvailable(env, 5000001n), false);
  assert.equal(bbpsPaymentAvailable({ ...env, BBPS_PAYMENT_ENABLED: "false" }, 10000n), false);
  const restricted = serviceFixture({
    policy: readBbpsPaymentPolicy,
    paymentEnv: { ...env, BBPS_MAX_BILL_AMOUNT: "100" },
  });
  await assert.rejects(restricted.service.pay("10", body, "test-key-1"), {
    code: "BBPS_AMOUNT_UNSUPPORTED",
  });
  assert.ok(!restricted.calls.includes("wallet"));
  assert.ok(!restricted.calls.includes("submit"));
  const enabled = serviceFixture({ policy: readBbpsPaymentPolicy });
  assert.equal((await enabled.service.pay("10", body, "test-key-1")).status, "PENDING");
  assert.equal(enabled.calls.filter((call) => call === "submit").length, 1);
});
test("pay checks owner binding, input, expiry, and limits before wallet or provider", async () => {
  for (const modified of [
    { ...body, amount: "bad" },
    { ...body, card: "1234567890123456" },
    { ...body, pan: "bad" },
  ]) {
    const f = serviceFixture();
    await assert.rejects(f.service.pay("10", modified, "test-key-1"), {
      code: "BBPS_INPUT_INVALID",
    });
    assert.deepEqual(f.calls, []);
  }
  for (const [f, user, input] of [
    [serviceFixture(), "11", body],
    [serviceFixture(), "10", { ...body, card: "9999" }],
    [serviceFixture({ clock: 121000 }), "10", body],
  ]) {
    await assert.rejects(f.service.pay(user, input, "test-key-1"), {
      code: "BBPS_ENQUIRY_EXPIRED",
    });
    assert.ok(!f.calls.includes("wallet"));
  }
  const f = serviceFixture({ s: snapshot("50000") });
  await assert.rejects(f.service.pay("10", { ...body, amount: "50000.00", expectedCustomerPayable: "50500.00" }, "test-key-1"), {
    code: "BBPS_INPUT_INVALID",
  });
  assert.ok(!f.calls.includes("providerBalance"));
});
test("one paise short in main wallet stops before provider balance or submission", async () => {
  const f = serviceFixture({ wallet: 1009999n });
  await assert.rejects(f.service.pay("10", body, "test-key-1"), {
    code: "BBPS_INSUFFICIENT_WALLET",
  });
  assert.ok(!f.calls.includes("reserve"));
});
test("commit failure stops payment submission", async () => {
  const f = serviceFixture({ reserveError: true });
  await assert.rejects(f.service.pay("10", body, "test-key-1"));
  assert.ok(!f.calls.includes("submit"));
});
test("debit commits before the one payment submission; timeout stays pending and is replayable", async () => {
  const f = serviceFixture({ payError: true });
  const first = await f.service.pay("10", body, "test-key-1");
  assert.equal(first.status, "PENDING");
  assert.equal(first.customerPayable, "10100.00");
  assert.equal(first.coinsCredited, "0.000000");
  assert.ok(f.calls.indexOf("commit") < f.calls.indexOf("submit"));
  assert.ok(!f.calls.includes("providerBalance"));
  assert.deepEqual(await f.service.pay("10", body, "test-key-1"), first);
  assert.deepEqual(await f.service.pay("10", body, "test-key-2"), first);
  await assert.rejects(
    f.service.pay("10", { ...body, card: "0000" }, "test-key-1"),
    { code: "IDEMPOTENCY_KEY_REUSED" },
  );
  assert.equal(f.calls.filter((x) => x === "submit").length, 1);
  await assert.rejects(f.service.readOrder("11", orderId), { statusCode: 404 });
});
test("matching status credits Coins and references once, not the pay response", async () => {
  const f = serviceFixture({ outcome: success, payError: true });
  const first = await f.service.pay("10", body, "test-key-1");
  assert.equal(first.status, "SUCCESS");
  assert.equal(first.coinsCredited, "5000.000000");
  assert.equal(first.bankReference, "bank-1");
  assert.deepEqual(
    await f.service.readOrder("10", orderId, { refresh: true }),
    first,
  );
  assert.equal(f.calls.filter((x) => x === "settle").length, 1);
});
test("worker only refreshes pending orders and coalesces simultaneous sweeps", async () => {
  const f = serviceFixture({ payError: true });
  await f.service.pay("10", body, "test-key-1");
  f.resetStatus();
  const worker = createBbpsStatusWorker({
    repository: f.repository,
    client: f.client,
    env,
  });
  await Promise.all([worker.sweep(), worker.sweep()]);
  assert.equal(f.calls.filter((x) => x === "submit").length, 1);
  assert.equal(f.calls.filter((x) => x === "status").length, 2);
});
test("client submits only the documented payload; status adapter never trusts a pay response", async () => {
  const calls = [];
  const client = createInspayClient({
    env,
    fetchImpl: async (url, options) => {
      calls.push([url, JSON.parse(options.body)]);
      return {
        ok: true,
        json: async () => ({
          status: "Success",
          orderid: orderId,
          amount: "1.00",
          txid: "tx-1",
          opid: "bank-1",
        }),
      };
    },
  });
  await client.submitBillPayment({
    opcode: "TEST",
    mobile: "9999999999",
    card: "0012",
    orderid: orderId,
    amount: "10000.00",
    fetch_id: "fetch-1",
  });
  assert.deepEqual(calls[0], [
    "https://inspay.in/v4/credit_card/bill_pay",
    {
      opcode: "TEST",
      mobile: "9999999999",
      card: "0012",
      orderid: orderId,
      amount: "10000.00",
      fetch_id: "fetch-1",
      username: "mock",
      token: "mock",
    },
  ]);
  assert.deepEqual(
    await client.getOrderStatus({ orderid: orderId, amountPaise: 1000000n }),
    { status: "UNKNOWN" },
  );
});

function repositoryFixture({
  wallet = { balance: "10200.00", locked: "100.00" },
  ledger = [{ id: "1", entry_type: "CREDIT", reason: "ADD_MONEY_SETTLEMENT", before_paise: "0", after_paise: "1020000", payment_id: "1" }],
  events = [{ kind: "GRANT", ledger_entry_id: "1", delta_paise: "1020000" }],
  paymentSnapshot = snapshot(),
  active = false,
  failLedger = false,
  config = configuration,
  valid = true,
  debit = "10100.00",
  order = makeRow(),
} = {}) {
  const calls = [];
  const conn = {
    async beginTransaction() {
      calls.push(["begin"]);
    },
    async commit() {
      calls.push(["commit"]);
    },
    async rollback() {
      calls.push(["rollback"]);
    },
    release() {
      calls.push(["release"]);
    },
    destroy() {
      calls.push(["destroy"]);
    },
    async execute(sql, args) {
      calls.push([sql, args]);
      if (sql.startsWith("SELECT id FROM services")) return [[{ id: 1 }]];
      if (sql.includes("AND (idempotency_key=")) return [[]];
      if (sql.includes("active_card_binding="))
        return [active ? [{ id: "2" }] : []];
      if (sql.includes("FROM users u JOIN kyc_cases")) return [[{ id: "10" }]];
      if (sql.includes("AS locked")) return [[wallet]];
      if (sql.includes("FROM wallet_ledger_entries l FORCE INDEX")) return [ledger];
      if (sql.includes("FROM payout_eligibility_events")) return [events];
      if (sql.includes("AS valid")) return [[{ valid: Number(valid) }]];
      if (sql.startsWith("INSERT INTO bbps_orders"))
        return [{ affectedRows: 1 }];
      if (sql.includes("FROM bbps_orders WHERE request_id=")) return [[order]];
      if (sql.startsWith("UPDATE user_wallets")) return [{ affectedRows: 1 }];
      if (sql.startsWith("INSERT INTO wallet_ledger_entries")) {
        if (failLedger) throw new Error("ledger failure");
        return [{ affectedRows: 1 }];
      }
      if (
        sql.includes("FROM wallet_ledger_entries") &&
        sql.includes("FOR SHARE")
      )
        return [[{ amount: debit }]];
      if (sql.startsWith("INSERT INTO coin_ledger_entries"))
        return [{ affectedRows: 1 }];
      if (sql.startsWith("UPDATE bbps_orders SET status='SUCCESS'")) {
        order = {
          ...order,
          status: "SUCCESS",
          provider_reference: "tx-1",
          provider_operator_reference: "bank-1",
        };
        return [{ affectedRows: 1 }];
      }
      throw new Error("Unhandled SQL: " + sql);
    },
  };
  const repository = createBbpsOrdersRepository({
    db: { getConnection: async () => conn },
    resolvePricing: async (_id, c, o) => {
      assert.equal(c, conn);
      assert.equal(o.lock, true);
      return config;
    },
    checkKyc: async () => {},
  });
  const reserve = () =>
    repository.reserve({
      userId: "10",
      idempotencyKey: "test-key-1",
      payloadHash: "hash",
      snapshot: paymentSnapshot,
      enquiryId,
      requestId: orderId,
      fetchHash: "fetch-hash",
      validUntil: 120000,
    });
  return { repository, calls, reserve };
}
test("reservation locks wallet, debits principal plus scheme charge, and writes one source ledger before commit", async () => {
  const f = repositoryFixture();
  assert.equal((await f.reserve()).created, true);
  const wallet = f.calls.find(([sql]) => sql.startsWith("UPDATE user_wallets"));
  assert.deepEqual(wallet[1], ["100.00", "10", "10200.00", "100.00"]);
  assert.ok(
    f.calls.find(
      ([sql]) => sql.includes("AS locked") && sql.includes("FOR UPDATE"),
    ),
  );
  const ledger = f.calls.find(([sql]) =>
    sql.startsWith("INSERT INTO wallet_ledger_entries"),
  );
  assert.deepEqual(ledger[1], [
    "10",
    "10100.00",
    "10200.00",
    "100.00",
    "1",
    "bbps:debit:" + orderId,
  ]);
  assert.ok(
    f.calls.indexOf(ledger) < f.calls.findIndex(([sql]) => sql === "commit"),
  );
});
test("locked funds, active card, stale pricing and expiry cause no debit", async () => {
  assert.deepEqual(availableMain({ balance: "10200.00", locked: "100.00" }), {
    balance: 1020000n,
    available: 1010000n,
  });
  const cases = [
    [
      { wallet: { balance: "10200.00", locked: "100.01" } },
      "BBPS_INSUFFICIENT_WALLET",
    ],
    [{ active: true }, "BBPS_ORDER_EXISTS"],
    [{ config: { ...configuration, versionId: "9" } }, "BBPS_QUOTE_CHANGED"],
    [{ valid: false }, "BBPS_ENQUIRY_EXPIRED"],
  ];
  for (const [opts, code] of cases) {
    const f = repositoryFixture(opts);
    await assert.rejects(f.reserve(), { code });
    assert.ok(f.calls.some(([sql]) => sql === "rollback"));
    assert.ok(!f.calls.some(([sql]) => sql.startsWith("UPDATE user_wallets")));
  }
});
test("BBPS rejects fabricated, unproven and disputed MAIN funds before any order or debit", async () => {
  const cases = [
    [
      { wallet: { balance: "195.00", locked: "0.00" }, paymentSnapshot: snapshot("100"), ledger: [], events: [] },
      "PAYOUT_ELIGIBILITY_INCOMPLETE",
    ],
    [{ events: [] }, "BBPS_INSUFFICIENT_WALLET"],
    [{ events: [{ kind: "GRANT", ledger_entry_id: "1", delta_paise: "1000000" }] }, "BBPS_INSUFFICIENT_WALLET"],
    [{ events: [{ kind: "REVOKE", ledger_entry_id: "1", delta_paise: "0" }] }, "PAYOUT_ELIGIBILITY_DISPUTED"],
  ];
  for (const [opts, code] of cases) {
    const f = repositoryFixture(opts);
    await assert.rejects(f.reserve(), { code });
    const sql = f.calls.map(([statement]) => statement);
    assert.ok(sql.indexOf("rollback") > sql.findIndex(statement => statement.includes("FROM payout_eligibility_events")));
    assert.ok(sql.findIndex(statement => statement.includes("AS locked") && statement.includes("FOR UPDATE")) <
      sql.findIndex(statement => statement.includes("FROM wallet_ledger_entries l FORCE INDEX")));
    assert.ok(!sql.some(statement => /^(INSERT|UPDATE) /.test(statement)));
    assert.ok(!sql.includes("commit"));
  }
});
test("ledger error rolls back debit transaction and cannot authorize dispatch", async () => {
  const f = repositoryFixture({ failLedger: true });
  await assert.rejects(f.reserve(), { code: "BBPS_ORDER_UNAVAILABLE" });
  assert.ok(f.calls.some(([sql]) => sql === "rollback"));
  assert.ok(!f.calls.some(([sql]) => sql === "commit"));
});
test("status settlement checks actual debit and credits Coins once in the same transaction", async () => {
  const f = repositoryFixture();
  assert.equal(
    (await f.repository.settleSuccess(orderId, success)).status,
    "SUCCESS",
  );
  assert.equal(
    (await f.repository.settleSuccess(orderId, success)).status,
    "SUCCESS",
  );
  assert.equal(
    f.calls.filter(([sql]) => sql.startsWith("INSERT INTO coin_ledger_entries"))
      .length,
    1,
  );
  const incorrect = repositoryFixture({ debit: "10099.99" });
  await assert.rejects(incorrect.repository.settleSuccess(orderId, success), {
    code: "BBPS_ORDER_UNAVAILABLE",
  });
  assert.ok(
    !incorrect.calls.some(([sql]) =>
      sql.startsWith("INSERT INTO coin_ledger_entries"),
    ),
  );
});

test("concurrent debit with an insufficient remaining wallet recovers the original order", async () => {
  const f = serviceFixture({ concurrentDebit: true });
  const receipt = await f.service.pay("10", body, "test-key-1");
  assert.equal(receipt.orderId, orderId);
  assert.equal(receipt.status, "PENDING");
  assert.equal(f.calls.filter((call) => call === "replay").length, 2);
  assert.ok(!f.calls.includes("reserve"));
  assert.ok(!f.calls.includes("submit"));
});

test("payment response reads the durable receipt if another worker settled the order", async () => {
  const f = serviceFixture({ concurrentSettlement: true });
  const receipt = await f.service.pay("10", body, "test-key-1");
  assert.equal(receipt.status, "SUCCESS");
  assert.equal(receipt.bankReference, "bank-1");
  assert.equal(f.calls.filter((call) => call === "submit").length, 1);
  assert.ok(!f.calls.includes("status"));
});

test("partial payment charges, dispatch, reconciliation and replay use selected principal", async () => {
  const f = serviceFixture({ outcome: success, policy: readBbpsPaymentPolicy });
  const partial = { ...body, amount: "100.00", expectedCustomerPayable: "101.00" };
  const receipt = await f.service.pay("10", partial, "partial-key");
  assert.equal(receipt.billAmount, "100.00");
  assert.equal(receipt.serviceCharge, "1.00");
  assert.equal(receipt.customerPayable, "101.00");
  assert.equal(receipt.coinsCredited, "50.000000");
  assert.equal(receipt.status, "SUCCESS");
  assert.deepEqual(await f.service.pay("10", partial, "partial-key"), receipt);
  await assert.rejects(f.service.pay("10", { ...partial, amount: "200.00", expectedCustomerPayable: "202.00" }, "partial-key"), { code: "IDEMPOTENCY_KEY_REUSED" });
  assert.equal(f.calls.filter(x => x === "submit").length, 1);
});

test("unsupported amount, altered payable or missing review cannot debit or dispatch", async () => {
  for (const [overrides, code] of [
    [{ amount: "99.99", expectedCustomerPayable: "100.99" }, "BBPS_AMOUNT_UNSUPPORTED"],
    [{ amount: "10000.01", expectedCustomerPayable: "10100.01" }, "BBPS_AMOUNT_UNSUPPORTED"],
    [{ amount: "50000.01", expectedCustomerPayable: "50500.01" }, "BBPS_AMOUNT_UNSUPPORTED"],
    [{ amount: "100.00", expectedCustomerPayable: "100.00" }, "BBPS_QUOTE_CHANGED"],
    [{ amount: undefined, expectedCustomerPayable: undefined }, "BBPS_INPUT_INVALID"],
  ]) {
    const f = serviceFixture({ policy: readBbpsPaymentPolicy });
    await assert.rejects(f.service.pay("10", { ...body, ...overrides }, "test-key-1"), { code });
    assert.ok(!f.calls.includes("wallet"));
    assert.ok(!f.calls.includes("submit"));
  }
});
