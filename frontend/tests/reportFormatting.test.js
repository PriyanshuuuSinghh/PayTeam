import test from "node:test";
import assert from "node:assert/strict";
import {
  csvCell,
  initialReportFilters,
  reportCsv,
  reportStatus,
  walletDisplay,
  transactionDetail,
} from "../src/myapp/reports/reportFormatting.js";
import { customerReportPages } from "../src/myapp/reports/reportPages.js";
test("five report routes use unique paths", () => {
  assert.equal(customerReportPages.length, 5);
  assert.equal(new Set(customerReportPages.map((p) => p.to)).size, 5);
});
test("default range follows IST date, not UTC or browser timezone", () => {
  assert.deepEqual(initialReportFilters(new Date("2026-12-09T20:00:00Z")), {
    from: "2026-12-04",
    to: "2026-12-10",
    q: "",
    status: "all",
    kind: "all",
  });
});
test("wallet displays only real posted signed amounts", () => {
  assert.deepEqual(walletDisplay(null), { text: "—", tone: "neutral" });
  assert.deepEqual(walletDisplay("-742.00"), {
    text: "−₹742.00",
    tone: "danger",
  });
  assert.deepEqual(walletDisplay("96.53"), {
    text: "+₹96.53",
    tone: "success",
  });
  assert.equal(walletDisplay("0.00").tone, "neutral");
});
test("unknown and reconciliation statuses are not successful", () => {
  assert.equal(
    reportStatus({ status: "PENDING", rawStatus: "UNKNOWN" }),
    "Pending review",
  );
  assert.equal(
    reportStatus({ status: "FAILED", rawStatus: "REVERSED" }),
    "Reversed",
  );
});
test("CSV escapes provider formulas and quotes", () => {
  assert.equal(csvCell("=CMD(1)"), `"'=CMD(1)"`);
  assert.equal(csvCell("  +1"), `"'  +1"`);
  assert.equal(csvCell('a"b'), '"a""b"');
});
test("Wallet column appears in All Reports CSV only, amounts remain numeric", () => {
  const row = {
    kind: "pg",
    gateway: "SILVER_PG_5",
    service: "Add Money",
    requestId: "TXN",
    providerReference: "=1+1",
    createdAt: "2026-12-10T00:00:00Z",
    amount: "1000.00",
    status: "SUCCESS",
    rawStatus: "SUCCESS",
    walletDelta: "-96.53",
  };
  const all = reportCsv([row], true);
  const specific = reportCsv([row], false);
  assert.match(all, /Posted wallet change/);
  assert.match(all, /,-96\.53$/);
  assert.doesNotMatch(specific, /Posted wallet change|-96\.53/);
  assert.match(all, /"'=1\+1"/);
});

test("credit card BBPS reports show Inspay, never payout or pay-in details", () => {
  const row = { kind: "bbps", status: "PENDING", rawStatus: "PENDING", needsReconciliation: true };
  assert.equal(transactionDetail(row), "Inspay");
  assert.equal(reportStatus(row), "Pending review");
});
