import assert from "node:assert/strict";
import test from "node:test";
import { createDmtReconciliationQueue } from "../src/modules/payments/payout/dmtReconciliationQueue.js";

test("admin queue returns submitted, unresolved funded and development payouts without destination details", async () => {
  const calls = [];
  const list = createDmtReconciliationQueue({
    db: {
      async execute(sql, args) {
        calls.push({ sql, args });
        return [
          [
            {
              source: "WALLET",
              id: "3",
              userId: "17",
              requestId: "request-3",
              status: "PENDING",
              amountPaise: "8500",
              enteredPaise: "10000",
              providerReference: "NEXA1",
              createdAt: new Date("2026-12-09T03:00:00Z"),
            },
            {
              source: "DEVELOPMENT_TEST",
              id: "4",
              userId: "18",
              requestId: "request-4",
              status: "UNKNOWN",
              amountPaise: "8500",
              enteredPaise: "10000",
              providerReference: null,
              createdAt: new Date("2026-12-09T03:01:00Z"),
            },
          ],
        ];
      },
    },
  });
  const result = await list({ offset: 20, developmentAvailable: false });
  assert.deepEqual(calls[0].args, [21, 20]);
  assert.match(calls[0].sql, /JOIN dmt_payout_dispatch_details/);
  assert.match(calls[0].sql, /p\.status IN \('PENDING','UNKNOWN'\)/);
  assert.match(calls[0].sql, /o\.state IN \('SUBMITTING','UNCERTAIN'\)/);
  assert.match(calls[0].sql, /p\.dispatch_state IN \('SUBMITTING','WAITING'\)/);
  assert.deepEqual(
    result.requests.map((row) => [
      row.amount,
      row.enteredAmount,
      row.reconciliationAvailable,
    ]),
    [
      ["85.00", "100.00", true],
      ["85.00", "100.00", false],
    ],
  );
  assert.equal(result.nextOffset, null);
  assert.doesNotMatch(
    JSON.stringify(result),
    /accountNumber|bank_account|emailId/,
  );
  await assert.rejects(list({ offset: -1 }), { statusCode: 400 });
  assert.equal(calls.length, 1);
});
