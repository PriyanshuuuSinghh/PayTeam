import assert from "node:assert/strict";
import test from "node:test";
import { createTransactionHistory } from "./transactionHistory.js";

test("transaction history binds the authenticated owner to all three sources and pages the combined records", async () => {
  const calls = [];
  const db = {
    async execute(sql, params) {
      calls.push({ sql, params });
      return [
        [
          {
            source: "DMT_DEVELOPMENT",
            id: "1",
            requestId: "test",
            status: "PENDING",
            amountPaise: "13500",
            transferAmountPaise: "12000",
            createdAt: new Date(),
          },
          {
            source: "DMT_WALLET",
            id: "1",
            requestId: "funded",
            status: "PENDING",
            amountPaise: "50000",
            createdAt: new Date(),
          },
          ...Array.from({ length: 19 }, (_, i) => ({
            source: "ADD_MONEY",
            id: String(i + 1),
            requestId: `add-${i}`,
            status: "SUCCESS",
            amountPaise: "125",
            createdAt: new Date(),
          })),
        ],
      ];
    },
  };
  const page = await createTransactionHistory({ db })({
    userId: "42",
    offset: 20,
  });
  assert.deepEqual(calls[0].params, ["42", "42", "42", 21, 20]);
  assert.match(calls[0].sql, /JOIN dmt_payout_dispatch_details/);
  assert.match(
    calls[0].sql,
    /CAST\(p.amount_paise AS CHAR\) AS transferAmountPaise, p.created_at AS createdAt\s+FROM dmt_dev_unfunded_payouts/,
  );
  assert.equal(page.items.length, 20);
  assert.equal(page.nextOffset, 40);
  assert.deepEqual(page.items[0], {
    source: "DMT_DEVELOPMENT",
    id: "1",
    requestId: "test",
    status: "PENDING",
    amount: "135.00",
    transferAmount: "120.00",
    createdAt: page.items[0].createdAt,
  });
  assert.equal(page.items[1].amount, "500.00");
  assert.equal(page.items[2].amount, "1.25");
  await assert.rejects(
    createTransactionHistory({ db })({ userId: "42", offset: -1 }),
  );
});
