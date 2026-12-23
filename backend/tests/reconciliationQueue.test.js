import assert from "node:assert/strict";
import test from "node:test";
import { createReconciliationService } from "../src/modules/admin/operations/reconciliation.service.js";

function fixture(summary, items) {
  const replies = [[summary], items],
    calls = [],
    lifecycle = [];
  const db = {
    execute: async (sql, params) => {
      calls.push({ sql, params });
      assert.ok(replies.length);
      return [replies.shift()];
    },
    beginTransaction: async () => lifecycle.push("begin"),
    commit: async () => lifecycle.push("commit"),
    rollback: async () => lifecycle.push("rollback"),
    release: () => lifecycle.push("release"),
  };
  return { pool: { getConnection: async () => db }, calls, lifecycle };
}
const wallet = {
  id: "DMT:1",
  source: "WALLET",
  service: "DMT",
  amountPaise: "10525",
  flagged: 1,
};
const pg = {
  id: "PG:1",
  source: "PG",
  service: "PG",
  amountPaise: "10000",
  flagged: 0,
};

test("live reconciliation queue includes PG, funded DMT and BBPS; excludes development totals and new case tables", async () => {
  const f = fixture({ total: 2, flagged: 1, awaiting: 1 }, [wallet, pg]);
  const service = createReconciliationService(f.pool, {
    canCheck: (row) => row.service === "PG" || row.service === "BBPS",
  });
  const data = await service.list({});
  assert.deepEqual(data.summary, { total: 2, flagged: 1, awaiting: 1 });
  assert.equal(data.rows[0].statusCheckAvailable, false);
  assert.equal(data.rows[0].amount, "105.25");
  assert.equal(data.rows[1].statusCheckAvailable, true);
  for (const { sql } of f.calls) {
    assert.match(sql, /FROM payment_transactions/);
    assert.match(sql, /FROM payouts/);
    assert.match(sql, /FROM bbps_orders/);
    assert.match(sql, /q\.service<>'DMT_TEST'/);
    assert.match(sql, /r\.state='HELD'/);
    assert.doesNotMatch(sql, /canResolve|can_resolve/);
    assert.doesNotMatch(sql, /ops_financial_cases|INSERT INTO|UPDATE payouts/);
  }
  assert.deepEqual(f.lifecycle, ["begin", "commit", "release"]);
});

test("service and search filters bind values, flagged pagination uses filtered count", async () => {
  const f = fixture({ total: 5, flagged: 2, awaiting: 3 }, [wallet]);
  const result = await createReconciliationService(f.pool).list({
    service: "DMT",
    state: "flagged",
    search: "X' OR 1=1",
    page: "2",
    pageSize: "10",
  });
  assert.equal(result.total, 2);
  assert.deepEqual(f.calls[0].params, [
    "DMT",
    "X' OR 1=1",
    "X' OR 1=1",
    "X' OR 1=1",
  ]);
  assert.deepEqual(f.calls[1].params, [...f.calls[0].params, 10, 10]);
  assert.match(f.calls[1].sql, /AND q\.flagged=1 ORDER BY/);
  assert.doesNotMatch(f.calls[1].sql, /X' OR 1=1/);
});

test("DMT and development payouts are view-only, BBPS exposes available verification", async () => {
  const dev = { ...wallet, id: "DMT_TEST:1", service: "DMT_TEST" };
  const bbps = { ...pg, id: "BBPS:1", service: "BBPS" };
  const f = fixture({ total: 3, flagged: 2, awaiting: 1 }, [wallet, dev, bbps]);
  const result = await createReconciliationService(f.pool, {
    canCheck: (row) => row.service === "BBPS",
  }).list({});
  assert.deepEqual(
    result.rows.map((row) => row.statusCheckAvailable),
    [false, false, true],
  );
  assert.ok(result.rows.every((row) => !("reconciliationAvailable" in row)));
});

test("recorded resolutions read original DMT audit evidence and are not actionable", async () => {
  const f = fixture({ total: 1, flagged: 0, awaiting: 0 }, [
    { ...wallet, evidenceReference: "provider-ref", adminId: "1" },
  ]);
  const result = await createReconciliationService(f.pool, {
    canCheck: () => true,
  }).list({ view: "history" });
  assert.equal(result.rows[0].statusCheckAvailable, false);
  assert.equal(result.rows[0].evidenceReference, "provider-ref");
  assert.match(f.calls[0].sql, /FROM dmt_payout_admin_reconciliations/);
  assert.doesNotMatch(f.calls[0].sql, /ops_financial_cases/);
});

test("reconciliation rejects invalid filters and unsupported PG admin resolution history", async () => {
  const service = createReconciliationService({
    getConnection: () => assert.fail("Database not expected"),
  });
  for (const query of [
    { view: "other" },
    { service: "bad" },
    { state: "SUCCESS" },
    { view: "history", service: "PG" },
    { view: "history", state: "flagged" },
    { page: "0" },
    { unexpected: "1" },
  ])
    await assert.rejects(service.list(query), { statusCode: 400 });
});
