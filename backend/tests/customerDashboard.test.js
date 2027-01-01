import test from "node:test";
import assert from "node:assert/strict";
import {
  createCustomerDashboardReader,
  dashboardWindows,
} from "../src/modules/payments/shared/customerDashboard.js";
test("dashboard uses IST month/day boundaries, including year rollover", () => {
  const w = dashboardWindows(new Date("2026-12-31T19:00:00Z"));
  assert.equal(w.monthStart, "2026-12-31 18:30:00");
  assert.equal(w.end, "2027-01-01 18:30:00");
  assert.equal(w.trendStart, "2026-12-25 18:30:00");
  assert.equal(w.days.at(-1), "2027-01-01");
});
test("owner-scoped full-history metrics use exact paise, wallet snapshot, and real recent records", async () => {
  const userId = "52";
  const calls = [];
  let analyticsRequested = false;
  const db = {
    async execute(sql, args) {
      calls.push({ sql, args });
      if (sql.includes("AS transactionCount"))
        return [
          [
            {
              transactionCount: "125",
              monthTransactionCount: "12",
              cashback: "1.25",
              coinsCredited: "2.123456",
            },
          ],
        ];
      if (sql.includes("AS payoutSpend"))
        return [[{ payoutSpend: "96.53", verificationSpend: "0.47", bbpsSpend: "11.80" }]];
      if (sql.includes("AS activity"))
        return [[{ day_key: "2026-12-08", amountPaise: "12500" }]];
      if (sql.includes("FROM bbps_orders") && sql.includes("LIMIT 5")) return [[{id:"8",requestId:"bbps-ref",amountPaise:"1000",status:"SUCCESS",createdAt:"2026-12-08T10:00:00Z"}]];
      return [
        [
          {
            source: "DMT_DEVELOPMENT",
            id: "8",
            requestId: "merchant-ref",
            amountPaise: "12000",
            status: "PENDING",
            createdAt: "2026-12-08T09:00:00Z",
          },
          {
            source: "DMT_WALLET",
            id: "8",
            requestId: "payout-ref",
            amountPaise: "10000",
            status: "SUCCESS",
            createdAt: "2026-12-08T08:00:00Z",
          },
        ],
      ];
    },
  };
  const read = createCustomerDashboardReader({
    db,
    gatewayCodes: ["SILVER_PG_5"],
    now: () => new Date("2026-12-08T10:00:00Z"),
    payinService: {
      async overview(input) {
        assert.equal(input.userId, userId);
        analyticsRequested = input.analyticsOnly === true;
        assert.equal(typeof input.loadAdditional, "function");
        assert.equal(calls.length, 0);
        return {
          additional: await input.loadAdditional(),
          balance: "0.00",
          settlementBalance: "96.53",
          transactions: [
            {
              transactionId: "7",
              request_id: "payment-ref",
              gateway: "SILVER_PG_5",
              amount: "98.00",
              status: "SUCCESS",
              createdAt: "2026-12-07T07:00:00Z",
            },
            ...Array.from({ length: 3 }, (_, i) => ({
              transactionId: String(6 - i), request_id: `older-${i}`,
              gateway: "SILVER_PG_5", amount: "10.00", status: "FAILED",
              createdAt: `2026-12-0${6-i}T07:00:00Z`,
            })),
          ],
        };
      },
    },
  });
  const data = await read({ userId });
  assert.equal(data.settlementBalance, "96.53");
  assert.equal(data.transactionCount, "125");
  assert.equal(data.monthTransactionCount, "12");
  assert.equal(data.monthSpent, "108.80");
  assert.equal(data.savings, "1.25");
  assert.equal(data.coinsCredited, "2.123456");
  assert.deepEqual(data.categories, ["96.53", "0.47", "11.80"]);
  assert.equal(data.trend.length, 7);
  assert.equal(data.trend[0].amount, "0.00");
  assert.equal(data.trend.at(-1).amount, "125.00");
  assert.deepEqual(
    data.transactions.map((x) => x.kind),
    ["bbps", "payout", "payout", "payin", "payin"],
  );
  assert.deepEqual(
    data.transactions.slice(1, 3).map((x) => [x.source, x.amount, x.status]),
    [
      ["DMT_DEVELOPMENT", "120.00", "PENDING"],
      ["DMT_WALLET", "100.00", "SUCCESS"],
    ],
  );
  assert.equal(calls.length, 5);
  assert.ok(calls.every((x) => x.args[0] === userId));
  assert.match(calls[0].sql, /COUNT\(\*\) FROM dmt_dev_unfunded_payouts/);
  const monthlySql = calls[0].sql.split("AS transactionCount,")[1].split("AS monthTransactionCount")[0];
  assert.equal((monthlySql.match(/created_at>=\? AND \w.created_at<\?/g) || []).length, 4);
  assert.deepEqual(calls[0].args.slice(5, 18), [
    userId, "SILVER_PG_5", "2026-11-30 18:30:00", "2026-12-08 18:30:00",
    userId, "2026-11-30 18:30:00", "2026-12-08 18:30:00",
    userId, "2026-11-30 18:30:00", "2026-12-08 18:30:00",
    userId, "2026-11-30 18:30:00", "2026-12-08 18:30:00",
  ]);
  assert.match(calls[0].sql, /LEFT JOIN bbps_orders b ON b.id=c.bbps_order_id/);
  assert.equal(calls[0].args.length, (calls[0].sql.match(/\?/g)||[]).length);
  assert.equal(calls[2].args.length, (calls[2].sql.match(/\?/g)||[]).length);
  assert.match(calls[1].sql, /r.state='CONSUMED'/);
  assert.match(calls[2].sql, /reconciliation_required=0/);
  assert.doesNotMatch(calls[1].sql + calls[2].sql, /dmt_dev_unfunded_payouts/);
  assert.deepEqual(calls[3].args, [userId, userId]);
  assert.ok(calls.every((x) => /^SELECT\b/.test(x.sql)));
  assert.equal(analyticsRequested, false);
  calls.length = 0;
  const analytics = await read({ userId, analyticsOnly: true });
  assert.equal(analyticsRequested, true);
  assert.equal("balance" in analytics, false);
  assert.equal("settlementBalance" in analytics, false);
  assert.equal(analytics.monthSpent, data.monthSpent);
  assert.deepEqual(analytics.transactions, data.transactions);
});
// PayTeam dashboard reads run after wallet authorization
test("denied overview prevents dashboard queries", async () => {
  const read = createCustomerDashboardReader({
    db: {
      execute() {
        throw Error("must not query");
      },
    },
    gatewayCodes: ["SILVER_PG_5"],
    payinService: {
      async overview() {
        throw Error("denied");
      },
    },
  });
  await assert.rejects(read({ userId: "52" }), /denied/);
});
