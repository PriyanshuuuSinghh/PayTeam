import assert from "node:assert/strict";
import test from "node:test";
import { readDevelopmentReceipt } from "../src/modules/payments/payout/history/dmtDevelopmentPayout.js";

test("development receipt stays explicitly unfunded, payer-scoped and has no wallet operations", async () => {
  const sql = [];
  const db = {
    async execute(query, parameters) {
      sql.push(query);
        assert.match(query, /WHERE id=CAST\(\? AS UNSIGNED\) AND user_id=CAST\(\? AS UNSIGNED\)/);
      assert.deepEqual(parameters, ["5", "17"]);
      return [
        [
          {
            id: "5",
            requestId: "request-5",
            principalPaise: "8500",
            feePaise: "1500",
            status: "PENDING",
            reconciliationRequired: 0,
            providerReference: null,
            utr: null,
          },
        ],
      ];
    },
  };
  assert.deepEqual(await readDevelopmentReceipt({ userId: "17", payoutId: "5" }, db), {
    payoutId: "5",
    request_id: "request-5",
    amount: "85.00",
    totalDebit: "100.00",
    currency: "INR",
    status: "PENDING",
    reconciliation_required: false,
    developmentUnfunded: true,
    providerReference: null,
    utr: null,
  });
  assert.equal(sql.length, 1);
  assert.doesNotMatch(sql[0], /wallet|ledger|reservation/i);
});
