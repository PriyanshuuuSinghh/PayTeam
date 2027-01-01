import test from "node:test";
import assert from "node:assert/strict";
import { isOverviewPage, mapDashboardOverview, overviewKind } from "../src/myapp/dashboard/dashboardOverview.js";
import { mapTransactionRow } from "../src/myapp/transactions/transactionHistory.js";
const overview = () => ({
  balance: "0.00",
  settlementBalance: "96.53",
  transactionCount: "25",
  monthTransactionCount: "7",
  monthSpent: "0.00",
  savings: "0.00",
  coinsCredited: "0.000000",
  categories: ["0.00", "0.00"],
  trend: Array.from({ length: 7 }, (_, i) => ({ day: `2026-12-0${i + 2}`, amount: "0.00" })),
  transactions: [
    {
      kind: "payin",
      id: "7",
      requestId: "ABC-12345",
      gateway: "SILVER_PG_5",
      amount: "98.00",
      status: "SUCCESS",
      settlementType: "T_PLUS_1",
      settlementStatus: "AWAITING_FUNDS",
      createdAt: "2026-12-07T18:30:00Z",
    },
    {
      kind: "payout",
      id: "7",
      requestId: "PAYOUT-12",
      amount: "10.00",
      status: "FAILED",
      createdAt: "2026-12-08T01:00:00Z",
    },
  ],
});
test("zero balances remain real values, full count not recent length, and invoice links are scoped by type", () => {
  const value = mapDashboardOverview(overview());
  assert.equal(value.balance, "0.00");
  assert.equal(value.settlementBalance, "96.53");
  assert.equal(value.transactionCount, 25);
  assert.equal(value.monthTransactionCount, 7);
  assert.deepEqual(value.categories, [0, 0, 0]);
  assert.equal(value.trend.length, 7);
  assert.equal(value.transactions[0].invoiceUrl, "/user/payments/invoice?requestId=ABC-12345");
  assert.equal(value.transactions[1].invoiceUrl, "/user/payments/dmt/invoice?payoutId=7");
  assert.equal(value.transactions[0].status, "Successful");
  assert.notEqual(value.transactions[0].id, value.transactions[1].id);
});
test("instant provider success awaiting wallet credit remains pending, not a completed invoice", () => {
  const data = overview();
  Object.assign(data.transactions[0], {
    settlementType: "INSTANT",
    walletCredited: false,
    settlementStatus: "HELD",
  });
  assert.equal(mapDashboardOverview(data).transactions[0].status, "Pending");
});
test("merchant-funded payouts display the net transfer and open the separate receipt", () => {
  const data = overview();
  data.transactions.push({
    kind: "payout",
    source: "DMT_DEVELOPMENT",
    id: "7",
    requestId: "merchant-ref",
    amount: "120.00",
    status: "PENDING",
    createdAt: "2026-12-08T02:00:00Z",
  });
  const rows = mapDashboardOverview(data).transactions;
  assert.equal(rows[2].invoiceUrl, "/user/payments/dmt/invoice?payoutId=7&source=development");
  assert.equal(rows[2].service, "DMT payout · Merchant funded");
  assert.equal(rows[2].amount, "120.00");
  assert.equal(rows[2].status, "Pending");
  assert.equal(new Set(rows.map((row) => row.id)).size, 3);
  const { kind, ...merchant } = data.transactions[2];
  assert.equal(kind, "payout");
  assert.deepEqual(
    mapTransactionRow({ ...merchant, amount: "135.00", transferAmount: "120.00" }),
    rows[2],
  );
  assert.equal(mapTransactionRow({ ...merchant, status: "SUCCESS" }).status, "Successful");
});
test("invalid response is rejected instead of inventing zeros", () => {
  const data = overview();
  data.balance = null;
  assert.throws(() => mapDashboardOverview(data), /Invalid dashboard amount/);
});


test("only dashboard and wallet enable financial summary reads", () => {
  for (const path of ["/user/dashboard", "/user/wallet/"]) {
    assert.equal(isOverviewPage(path), true);
  }
  for (const path of ["/user/transactions", "/user/payments/transactions", "/user/reports", "/user/payments/add-money", "/user/payments/invoice", "/user/payments/dmt", "/user/profile", "/kyc", "/admin/dashboard"]) {
    assert.equal(isOverviewPage(path), false);
  }
});

test("wallet and dashboard use distinct summary identities", () => {
  assert.equal(overviewKind("/user/wallet/"), "wallet");
  assert.equal(overviewKind("/USER/DASHBOARD"), "dashboard");
  assert.equal(overviewKind("/user/reports"), null);
});
test("BBPS activity and spending are displayed separately from DMT payouts", () => {
  const data=overview();
  data.categories=["0.00","0.00","10100.00"];
  data.transactions.push({kind:"bbps",id:"7",requestId:"BBPS-TEST",amount:"10000.00",status:"SUCCESS",createdAt:"2026-12-08T01:00:00Z"});
  const result=mapDashboardOverview(data);
  assert.deepEqual(result.categories,[0,0,10100]);
  assert.equal(result.transactions[2].service,"Credit card bill payment");
  assert.equal(result.transactions[2].invoiceUrl,"/user/payments/bbps/invoice?orderId=BBPS-TEST");
  assert.equal(new Set(result.transactions.map(row=>row.id)).size,3);
});

test("BBPS refunded history keeps a distinct status and a durable invoice link", () => {
  const row = mapTransactionRow({ source: "BBPS", id: "3", requestId: "ref", amount: "100.00", status: "REFUNDED" });
  assert.equal(row.status, "Refunded");
  assert.equal(row.invoiceUrl, "/user/payments/bbps/invoice?orderId=ref");
});

test("monthly count is independent of lifetime count, including zero and older API responses", () => {
  const data = overview();
  data.monthTransactionCount = "0";
  assert.equal(mapDashboardOverview(data).monthTransactionCount, 0);
  delete data.monthTransactionCount;
  assert.equal(mapDashboardOverview(data).monthTransactionCount, null);
  for (const bad of ["-1", "1.5", "26", "9007199254740992"]) {
    data.monthTransactionCount = bad;
    assert.throws(() => mapDashboardOverview(data), /monthly transaction count/);
  }
});

test("independent dashboard analytics need no wallet fields and invalid history is isolated", async () => {
  const { mapDashboardAnalytics, mapDashboardBalances } = await import("../src/myapp/dashboard/dashboardOverview.js");
  const data = overview();
  delete data.balance;
  delete data.settlementBalance;
  data.transactions[0].requestId = "";
  const metrics = mapDashboardAnalytics(data);
  assert.equal(metrics.monthTransactionCount, 7);
  assert.equal(metrics.transactions, null);
  assert.equal(metrics.partial, true);
  assert.throws(() => mapDashboardBalances(data), /Invalid dashboard amount/);
  assert.deepEqual(mapDashboardBalances(overview()), { balance: "0.00", settlementBalance: "96.53" });
});
