import assert from "node:assert/strict";
import test from "node:test";
import {
  validateDashboardSummary,
  formatDashboardPaise,
  dashboardOutcomes,
  dashboardDonut,
  dashboardChart,
  dashboardWalletDistribution,
} from "../src/myapp/admin/components/dashboardFinancialModel.js";

const service = (name, extra = {}) => ({
  service: name,
  total: 0,
  successful: 0,
  failed: 0,
  unresolved: 0,
  volumePaise: "0",
  successRate: null,
  ...extra,
});
function snapshot() {
  return {
    window: {
      start: 1797791400,
      end: 1797877800,
      timezone: "Asia/Kolkata",
      date: "2026-12-21",
    },
    customers: { total: 8, active: 8 },
    transactions: {
      total: 1,
      successful: 0,
      failedPayments: 0,
      reversed: 0,
      refunded: 0,
      cancelled: 0,
      reconciliationRequired: 0,
      unresolved: 1,
      volumePaise: "14900",
      currency: "INR",
      successRate: null,
      services: [
        service("Add Money", {
          total: 1,
          unresolved: 1,
          volumePaise: "14900",
          reversed: 0,
          reconciliationRequired: 0,
        }),
        service("BBPS", { refunded: 0 }),
        service("DMT Payouts", { cancelled: 0, reconciliationRequired: 0 }),
      ],
    },
    kyc: { pending: 0, underReview: 0 },
    wallet: {
      totalBalance: "191.00",
      currency: "INR",
      missingWalletCount: 0,
      balances: {
        main: "191.00",
        pg: "0.00",
        qr: "0.00",
        settlement: "0.00",
        locked: "0.00",
      },
      today: {
        credits: "0.00",
        debits: "0.00",
        adjustments: "0.00",
        currency: "INR",
        walletBalanceType: "MAIN",
      },
    },
  };
}
test("verified snapshot maps exact INR and null rate without inventing transactions", () => {
  const data = validateDashboardSummary(snapshot());
  const chart = dashboardChart(data.transactions.services, "volume");
  assert.equal(chart.total, "₹149.00");
  assert.deepEqual(chart.ticks, ["₹150", "₹100", "₹50", "₹0"]);
  assert.deepEqual(
    chart.bars.map((x) => [x.empty, x.value]),
    [
      [false, "₹149.00"],
      [true, "₹0.00"],
      [true, "₹0.00"],
    ],
  );
  assert.deepEqual(
    dashboardChart(data.transactions.services, "attempts").ticks,
    ["1", "0"],
  );
  assert.equal(
    dashboardDonut(dashboardOutcomes(data.transactions), 1),
    "#7dcdebbb 0% 100%",
  );
  assert.equal(data.transactions.successRate, null);
});

test("refunds are a separate pie segment; reconciliation is included in unresolved", () => {
  const data = snapshot(),
    t = data.transactions;
  Object.assign(t, {
    total: 10,
    successful: 3,
    failedPayments: 3,
    reversed: 1,
    refunded: 1,
    cancelled: 1,
    unresolved: 2,
    reconciliationRequired: 1,
    volumePaise: "600",
    successRate: 42.86,
    services: [
      service("Add Money", {
        total: 4,
        successful: 1,
        failed: 1,
        reversed: 1,
        unresolved: 1,
        reconciliationRequired: 1,
        volumePaise: "100",
        successRate: 33.33,
      }),
      service("BBPS", {
        total: 3,
        successful: 1,
        failed: 1,
        refunded: 1,
        volumePaise: "200",
        successRate: 33.33,
      }),
      service("DMT Payouts", {
        total: 3,
        successful: 1,
        cancelled: 1,
        unresolved: 1,
        reconciliationRequired: 0,
        volumePaise: "300",
        successRate: 100,
      }),
    ],
  });
  validateDashboardSummary(data);
  const gradient = dashboardDonut(dashboardOutcomes(t), t.total);
  assert.match(gradient, /#0751b5bb 0% 30%/);
  assert.match(gradient, /#ce788dbb 50% 70%/);
  assert.match(gradient, /#666cc1bb 80% 90%/);
  assert.match(gradient, /#b29ad8bb 90% 100%$/);
  assert.equal(dashboardOutcomes(t).reduce((sum,o)=>sum+o.value,0),t.total);
});
test("empty transaction day produces neutral donut and zero bars", () => {
  const data = snapshot();
  Object.assign(data.transactions, {
    total: 0,
    unresolved: 0,
    volumePaise: "0",
  });
  Object.assign(data.transactions.services[0], {
    total: 0,
    unresolved: 0,
    volumePaise: "0",
  });
  validateDashboardSummary(data);
  assert.equal(dashboardDonut(dashboardOutcomes(data.transactions), 0), null);
  assert.ok(
    dashboardChart(data.transactions.services, "volume").bars.every(
      (x) => x.empty && x.percent === 0,
    ),
  );
});
test("paise and distribution preserve exactness above the JS safe-integer limit", () => {
  assert.equal(
    formatDashboardPaise("9007199254740993"),
    "₹9,00,71,99,25,47,409.93",
  );
  const services = snapshot().transactions.services;
  services[0].volumePaise = "9007199254740993";
  services[1].volumePaise = "7";
  const chart = dashboardChart(services, "volume");
  assert.equal(chart.total, "₹9,00,71,99,25,47,410.00");
  assert.ok(chart.bars.every((x) => x.percent >= 0 && x.percent <= 100));
  const wallet = snapshot().wallet;
  assert.deepEqual(
    dashboardWalletDistribution(wallet).map((x) => x.width),
    [100, 0, 0, 0],
  );
  wallet.balances = { ...wallet.balances, main: "100.00", pg: "91.00" };
  const segments = dashboardWalletDistribution(wallet);
  assert.ok(Math.abs(segments.reduce((s, x) => s + x.width, 0) - 100) < 0.001);
});
test("missing wallets and invalid or inconsistent payload fail safely", () => {
  const data = snapshot();
  data.wallet.totalBalance = null;
  data.wallet.missingWalletCount = 1;
  validateDashboardSummary(data);
  assert.equal(dashboardWalletDistribution(data.wallet), null);
  for (const change of [
    (d) => delete d.transactions.refunded,
    (d) => (d.transactions.successRate = 0),
    (d) => (d.transactions.services[1].volumePaise = "1"),
    (d) => (d.transactions.failedPayments = 1),
    (d) => (d.wallet.today.walletBalanceType = "PG"),
    (d) => (d.wallet.totalBalance = "192.00"),
    (d) => (d.transactions.services[0].successRate = 0),
  ]) {
    const invalid = snapshot();
    change(invalid);
    assert.throws(
      () => validateDashboardSummary(invalid),
      /Invalid dashboard summary/,
    );
  }
});

test("ocean blue and ice blue donut segments preserve a 50/50 outcome split", () => {
  const outcomes = dashboardOutcomes({
    successful: 1,
    unresolved: 1,
    failedPayments: 0,
    cancelled: 0,
    reversed: 0,
    refunded: 0,
  });
  assert.deepEqual(
    outcomes.map(({ key, color }) => [key, color]),
    [
      ["successful", "#0751b5"],
      ["unresolved", "#7dcdeb"],
      ["failed", "#ce788d"],
      ["cancelled", "#879db4"],
      ["reversed", "#666cc1"],
      ["refunded", "#b29ad8"],
    ],
  );
  assert.equal(
    dashboardDonut(outcomes, 2),
    "#0751b5bb 0% 50%, #7dcdebbb 50% 100%",
  );
});
