import assert from "node:assert/strict";
import test from "node:test";
import { createRefundsService } from "../src/modules/admin/operations/refunds.service.js";

function fixture(responses) {
  const calls = [],
    events = [];
  const db = {
    execute: async (sql, params) => {
      calls.push({ sql, params });
      const response = responses.shift();
      if (response instanceof Error) throw response;
      assert.ok(response, "Unexpected query");
      return [response];
    },
    beginTransaction: async () => events.push("begin"),
    commit: async () => events.push("commit"),
    rollback: async () => events.push("rollback"),
    release: () => events.push("release"),
  };
  return { calls, events, pool: { getConnection: async () => db } };
}

test("refund history is based on confirmed wallet credits and their original debits, not case tables or failed status", async () => {
  const row = { id: "17", refundedPaise: "10525" };
  const f = fixture([
    [{ total: 2, refundedPaise: "200000000000000012345" }],
    [row],
  ]);
  const result = await createRefundsService(f.pool).history({
    from: "2026-01-01",
    to: "2026-01-01",
    page: "2",
    pageSize: "10",
    search: "REQ'1",
  });
  assert.deepEqual(result, {
    rows: [row],
    total: 2,
    refundedPaise: "200000000000000012345",
    page: 2,
    pageSize: 10,
  });
  for (const { sql, params } of f.calls) {
    assert.match(sql, /^SELECT/);
    assert.match(sql, /credit\.reason='PAYOUT_RELEASE'/);
    assert.match(sql, /debit\.reason='PAYOUT_DEBIT'/);
    assert.match(sql, /debit\.id=credit\.related_entry_id/);
    assert.match(sql, /debit\.user_id=p\.user_id/);
    assert.doesNotMatch(sql, /ops_financial_cases|p\.status\s*=/);
    assert.doesNotMatch(sql, /REQ'1/);
    assert.deepEqual(params.slice(0, 5), [
      "2025-12-31 18:30:00.000",
      "2026-01-01 18:30:00.000",
      "REQ'1",
      "REQ'1",
      "REQ'1",
    ]);
  }
  assert.deepEqual(f.calls[1].params.slice(-2), [10, 10]);
  assert.deepEqual(f.events, ["begin", "commit", "release"]);
});

test("refund history returns genuine zero values when there are no ledger credits", async () => {
  const f = fixture([[{ total: 0, refundedPaise: "0" }], []]);
  assert.deepEqual(await createRefundsService(f.pool).history({}), {
    rows: [],
    total: 0,
    refundedPaise: "0",
    page: 1,
    pageSize: 25,
  });
});

test("an unavailable database cannot be reported as no refunds", async () => {
  const error = new Error("Database unavailable");
  const f = fixture([error]);
  await assert.rejects(createRefundsService(f.pool).history({}), error);
  assert.deepEqual(f.events, ["begin", "rollback", "release"]);
});

test("refund history rejects invalid filters before opening a connection", async () => {
  const service = createRefundsService({
    getConnection: () => assert.fail("Unexpected connection"),
  });
  await assert.rejects(service.history({ status: "PENDING" }), {
    statusCode: 400,
  });
  await assert.rejects(service.history({ page: "0" }), { statusCode: 400 });
});

test("refund candidate is an existing funded payout with a matched held debit and no prior release", async () => {
  let calls = 0;
  const pool = {
    execute: async (sql, params) => {
      calls++;
      assert.match(sql, /r\.state='HELD'/);
      assert.match(sql, /o\.state IN \('SUBMITTING','UNCERTAIN'\)/);
      assert.match(sql, /p\.status IN \('PENDING','UNKNOWN'\)/);
      assert.match(sql, /JOIN dmt_payout_dispatch_details/);
      assert.match(sql, /debit\.amount\*100=r\.amount_paise/);
      assert.match(sql, /NOT EXISTS[\s\S]+credit\.reason='PAYOUT_RELEASE'/);
      assert.deepEqual(params, ["PT-DMT-1"]);
      return [
        [
          {
            requestId: "PT-DMT-1",
            status: "UNKNOWN",
            amountPaise: "10000",
            refundPaise: "10525",
          },
        ],
      ];
    },
  };
  const record = await createRefundsService(pool, {
    enabled: () => true,
  }).candidate({ requestId: "PT-DMT-1" });
  assert.equal(record.source, "WALLET");
  assert.equal(record.amount, "100.00");
  assert.equal(record.enteredAmount, "105.25");
  assert.equal(record.reconciliationAvailable, true);
  assert.equal(calls, 1);
});

test("refund lookup fails closed for unsupported or absent candidates and disabled execution", async () => {
  const disabled = createRefundsService(
    { execute: () => assert.fail("Disabled query") },
    { enabled: () => false },
  );
  await assert.rejects(disabled.candidate({ requestId: "PT-DMT-1" }), {
    statusCode: 503,
  });
  const enabled = createRefundsService(
    { execute: async () => [[]] },
    { enabled: () => true },
  );
  await assert.rejects(enabled.candidate({ requestId: "PT-DMT-1" }), {
    statusCode: 409,
  });
  await assert.rejects(enabled.candidate({ requestId: "PT';DROP" }), {
    statusCode: 400,
  });
  await assert.rejects(
    enabled.candidate({ requestId: "PT-DMT-1", amount: "1" }),
    { statusCode: 400 },
  );
});
