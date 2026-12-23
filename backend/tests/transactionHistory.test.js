import assert from "node:assert/strict";
import test from "node:test";
import { createTransactionHistory, readRecentPayouts } from "../src/modules/payments/shared/transactionHistory.js";

test("transaction history binds the authenticated owner to all four sources and pages the combined records", async () => {
  const calls = [];
  const db = { async execute(sql, params) {
    calls.push({ sql, params });
    return [[
      { source: "DMT_DEVELOPMENT", id: "1", requestId: "test", status: "PENDING", amountPaise: "13500",
        transferAmountPaise: "12000", createdAt: new Date() },
      { source: "DMT_WALLET", id: "1", requestId: "funded", status: "PENDING", amountPaise: "50000", createdAt: new Date() },
      { source: "BBPS", id: "1", requestId: "bbps", status: "REFUNDED", amountPaise: "10000", createdAt: new Date() },
      ...Array.from({ length: 18 }, (_, i) => ({ source: "ADD_MONEY", id: String(i + 1), requestId: `add-${i}`,
        status: "SUCCESS", amountPaise: "125", createdAt: new Date() })),
    ]];
  } };
  const page = await createTransactionHistory({ db })({ userId: "42", offset: 20 });
  assert.deepEqual(calls[0].params, ["42", "42", "42", "42", 21, 20]);
  assert.match(calls[0].sql, /JOIN dmt_payout_dispatch_details/);
  assert.match(calls[0].sql, /CAST\(p.amount_paise AS CHAR\) AS transferAmountPaise, p.created_at AS createdAt\s+FROM dmt_dev_unfunded_payouts/);
  assert.equal(page.items.length, 20);
  assert.equal(page.nextOffset, 40);
  assert.deepEqual(page.items[0], { source: "DMT_DEVELOPMENT", id: "1", requestId: "test", status: "PENDING",
    amount: "135.00", transferAmount: "120.00", createdAt: page.items[0].createdAt });
  assert.equal(page.items[1].amount, "500.00");
  assert.equal(page.items[2].amount, "100.00");
  assert.equal(page.items[2].status, "REFUNDED");
  assert.match(calls[0].sql, /FROM bbps_orders p WHERE p.user_id=CAST\(\? AS UNSIGNED\)/);
  assert.equal(page.items[3].amount, "1.25");
  await assert.rejects(createTransactionHistory({ db })({ userId: "42", offset: -1 }));
});

test("history rejects overflowing owner IDs and pagination before querying", async () => {
  const list = createTransactionHistory({ db: { execute() { assert.fail("Unexpected query"); } } });
  await assert.rejects(list({ userId: "18446744073709551616" }));
  await assert.rejects(list({ userId: "42", offset: Number.MAX_SAFE_INTEGER }));
});

test("dashboard recent payouts bound each source before merging the latest three", async () => {
  const rows = [{ id: "9", source: "DMT_WALLET", amountPaise: "100" }];
  const db = { async execute(sql, params) {
    assert.deepEqual(params, ["42", "42"]);
    assert.equal((sql.match(/ORDER BY p\.created_at DESC, p\.id DESC LIMIT 3/g) ?? []).length, 2);
    assert.match(sql, /ORDER BY createdAt DESC, source, CAST\(id AS UNSIGNED\) DESC LIMIT 3/);
    assert.doesNotMatch(sql, /JOIN dmt_payout_dispatch_details/);
    assert.match(sql, /transferAmountPaise AS amountPaise/);
    return [rows];
  } };
  assert.deepEqual(await readRecentPayouts(db, "42"), rows);
});
