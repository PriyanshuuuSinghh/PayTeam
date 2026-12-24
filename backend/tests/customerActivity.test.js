import test from "node:test";
import assert from "node:assert/strict";
import { createCustomerActivityReader } from "../src/modules/payments/shared/customerActivity.js";
function fixture(rows = [], denied = false) {
  const calls = [];
  const read = createCustomerActivityReader({
    db: {
      async execute(sql, args) {
        calls.push({ sql, args });
        return [rows];
      },
    },
    authorize: async (id) => {
      calls.push({ owner: id });
      if (denied) throw Error("denied");
    },
    gatewayCodes: ["SILVER_PG_5"],
    paymentFields: "CAST(id AS CHAR) AS id",
    projectPayment: (row) => ({
      ...row,
      request_id: "reference-123",
      amount: "10.00",
      payment_url: "private",
      calculation_snapshot: "private",
      checkoutIssued: true,
    }),
  });
  return { read, calls };
}
test("activity verifies owner before selecting records and rejects invalid cursors", async () => {
  const f = fixture([], true);
  await assert.rejects(f.read({ userId: "52", kind: "payin" }), /denied/);
  assert.deepEqual(f.calls, [{ owner: "52" }]);
  for (const input of [
    { userId: "52", kind: "ledger", before: "0" },
    { userId: "52", kind: "ledger", before: "18446744073709551616" },
    { userId: "52", kind: "other" },
    { userId: "0", kind: "payin" },
    { userId: "52", kind: ["payin"] },
  ])
    await assert.rejects(f.read(input));
  assert.equal(f.calls.length, 1);
});
test("payin cursor is owner scoped, bounded and excludes sensitive fields", async () => {
  const f = fixture(
    Array.from({ length: 21 }, (_, i) => ({
      id: String(40 - i),
      status: "PENDING",
    })),
  );
  const result = await f.read({ userId: "52", kind: "payin", before: "41" });
  assert.equal(result.items.length, 20);
  assert.equal(result.nextCursor, "21");
  assert.equal(result.items[0].checkoutIssued, true);
  assert.equal(result.items[0].requestId, "reference-123");
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.match(f.calls[1].sql, /WHERE user_id=CAST/);
  assert.match(f.calls[1].sql, /ORDER BY id DESC LIMIT 21$/);
  assert.deepEqual(f.calls[1].args, ["52", "SILVER_PG_5", "41"]);
});
test("payout amounts preserve exact paise and ledger entries preserve posted balances", async () => {
  const f = fixture([
    {
      id: "2",
      request_id: "payout-ref",
      amountPaise: "999999999999999999",
      status: "UNKNOWN",
      reconciliation_required: 1,
    },
  ]);
  const result = await f.read({ userId: "52", kind: "payout" });
  assert.equal(result.items[0].amount, "9999999999999999.99");
  assert.equal(result.items[0].reconciliation_required, true);
  assert.equal(result.nextCursor, null);
  const g = fixture([
    {
      id: "3",
      entryType: "DEBIT",
      amount: "1.25",
      balanceBefore: "10.00",
      balanceAfter: "8.75",
      source: "verification",
      private: "secret",
    },
  ]);
  const ledger = await g.read({ userId: "52", kind: "ledger" });
  assert.equal(ledger.items[0].balanceAfter, "8.75");
  assert.equal(ledger.items[0].source, "verification");
  assert.ok(!JSON.stringify(ledger).includes("secret"));
  assert.match(g.calls[1].sql, /FROM wallet_ledger_entries WHERE user_id=/);
});

test("ledger filters are bound to owner-scoped full history before applying the cursor", async () => {
  const f = fixture([]);
  await f.read({ userId: "52", kind: "ledger", before: "41", direction: "out", source: "bbps", from: "2026-12-23", to: "2026-12-23" });
  const { sql, args } = f.calls[1];
  assert.match(sql, /wallet_balance_type='MAIN'/);
  assert.match(sql, /balance_after < balance_before/);
  assert.match(sql, /created_at >= \? AND created_at < \? AND id </);
  assert.match(sql, /p.user_id=wallet_ledger_entries.user_id/);
  assert.match(sql, /b.user_id=wallet_ledger_entries.user_id/);
  assert.deepEqual(args, ["52", "bbps", "2026-12-22 18:30:00", "2026-12-23 18:30:00", "41"]);
  const g = fixture([]);
  await g.read({ userId: "52", kind: "ledger", direction: "in" });
  assert.match(g.calls[1].sql, /balance_after > balance_before/);
});

test("invalid filters never reach the database, including reversed and impossible dates", async () => {
  const f = fixture([]);
  for (const filters of [
    { direction: "other" }, { source: ["bbps"] }, { source: "bbps' OR 1=1" },
    { from: "2026-02-30" }, { to: "2026-12-22", from: "2026-12-23" },
    { to: ["2026-12-23"] }, { kind: "payin", source: "bbps" },
  ]) await assert.rejects(f.read({ userId: "52", kind: "ledger", ...filters }), /Invalid wallet statement filter/);
  assert.deepEqual(f.calls, []);
});

test("ledger projection returns safe references and no provider payload", async () => {
  const f = fixture([{ id: "4", source: "bbps", movementReason: "BBPS_REFUND", transactionReference: "ref-123", payoutId: null, provider_reference: "secret" }]);
  const { items } = await f.read({ userId: "52", kind: "ledger" });
  assert.equal(items[0].movementReason, "BBPS_REFUND");
  assert.equal(items[0].transactionReference, "ref-123");
  assert.equal(items[0].payoutId, null);
  assert.ok(!JSON.stringify(items).includes("secret"));
});
