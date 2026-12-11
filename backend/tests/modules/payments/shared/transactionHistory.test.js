import assert from "node:assert/strict";
import test from "node:test";
import { createPayinService } from "../../../../src/modules/payments/payin.service.js";
import { createTransactionHistory } from "../../../../src/modules/payments/shared/transactionHistory.js";

test("transaction history binds the authenticated owner to all three sources and pages the combined records", async () => {
  const calls = [];
  const db = { async execute(sql, params) {
    calls.push({ sql, params });
    return [[
      { source: "DMT_DEVELOPMENT", id: "1", requestId: "test", status: "PENDING", amountPaise: "13500",
        transferAmountPaise: "12000", createdAt: new Date() },
      { source: "DMT_WALLET", id: "1", requestId: "funded", status: "PENDING", amountPaise: "50000", createdAt: new Date() },
      ...Array.from({ length: 19 }, (_, i) => ({ source: "ADD_MONEY", id: String(i + 1), requestId: `add-${i}`,
        status: "SUCCESS", amountPaise: "125", createdAt: new Date() })),
    ]];
  } };
  const page = await createTransactionHistory({ db })({ userId: "42", offset: 20 });
  assert.deepEqual(calls[0].params, ["42", "42", "42", 21, 20]);
  assert.match(calls[0].sql, /JOIN dmt_payout_dispatch_details/);
  assert.match(calls[0].sql, /CAST\(p.amount_paise AS CHAR\) AS transferAmountPaise, p.created_at AS createdAt, p.reconciliation_required AS needsReconciliation\s+FROM dmt_dev_unfunded_payouts/);
  assert.equal(page.items.length, 20);
  assert.equal(page.nextOffset, 40);
  assert.deepEqual(page.items[0], { source: "DMT_DEVELOPMENT", id: "1", requestId: "test", status: "PENDING",
    amount: "135.00", transferAmount: "120.00", createdAt: page.items[0].createdAt });
  assert.equal(page.items[1].amount, "500.00");
  assert.equal(page.items[2].amount, "1.25");
  await assert.rejects(createTransactionHistory({ db })({ userId: "42", offset: -1 }));
});

test("payout history preserves legacy wallet records and distinguishes development receipt IDs", async () => {
  const db = { async execute(sql, params) {
    assert.deepEqual(params, ["42", "42", 21, 0]);
    assert.doesNotMatch(sql, /payment_transactions|JOIN dmt_payout_dispatch_details/);
    assert.match(sql, /FROM payouts p\s+WHERE p.user_id=CAST\(\? AS UNSIGNED\)/);
    assert.match(sql, /FROM dmt_dev_unfunded_payouts p WHERE p.user_id=CAST\(\? AS UNSIGNED\)/);
    const record = { id: "1", status: "PENDING", amountPaise: "13500", transferAmountPaise: "12000" };
    return [[
      { ...record, source: "DMT_DEVELOPMENT", requestId: "development-1", needsReconciliation: 1 },
      { ...record, source: "DMT_WALLET", requestId: "wallet-1", needsReconciliation: 0 },
    ]];
  } };
  const { items, nextOffset } = await createTransactionHistory({ db })({ userId: "42", payoutsOnly: true });
  assert.deepEqual(items.map(({ source, id, transferAmount, reconciliation_required }) =>
    ({ source, id, transferAmount, reconciliation_required })), [
    { source: "DMT_DEVELOPMENT", id: "1", transferAmount: "120.00", reconciliation_required: true },
    { source: "DMT_WALLET", id: "1", transferAmount: "120.00", reconciliation_required: undefined },
  ]);
  assert.equal(nextOffset, null);
});

test("the payout filter applies the existing customer activity authorization before reading receipts", async () => {
  let reads = 0;
  const db = { async execute() { reads += 1; return [[]]; } };
  const repository = { async customerFor(userId) {
    if (userId !== "42") throw new Error("Customer activity denied");
  } };
  const contexts = new Map([["SILVER_PG_5", { repository }]]);
  const service = createPayinService(db, { contexts });
  await assert.rejects(service.payoutActivity({ userId: "43", offset: 0 }), /Customer activity denied/);
  assert.equal(reads, 0);
  assert.deepEqual(await service.payoutActivity({ userId: "42", offset: 0 }), { items: [], nextOffset: null });
  assert.equal(reads, 1);
});
