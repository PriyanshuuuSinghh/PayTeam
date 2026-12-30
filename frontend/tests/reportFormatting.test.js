import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  csvCell,
  initialReportFilters,
  reportCsv,
  reportStatus,
  walletDisplay,
  transactionDetail,
  pgStatusCheckMessage,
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
    mainWalletBalance: "500.25",
    customerId: "42",
    customerName: "Test Customer",
  };
  const all = reportCsv([row], true);
  const specific = reportCsv([row], false);
  const adminAll = reportCsv([row], true, true);
  const adminSpecific = reportCsv([row], false, true);
  assert.match(all, /Posted wallet change/);
  assert.match(all, /,-96\.53$/);
  assert.doesNotMatch(specific, /Posted wallet change|-96\.53/);
  assert.match(all, /"'=1\+1"/);
  assert.doesNotMatch(all, /Main wallet balance|500\.25/);
  assert.match(adminAll, /"Customer ID","Customer name"/);
  assert.match(adminAll, /"Main wallet balance \(INR\)"/);
  assert.match(adminAll, /,500\.25$/);
  assert.doesNotMatch(adminAll, /Posted wallet change|-96\.53/);
  assert.doesNotMatch(adminSpecific, /Main wallet balance|Posted wallet change|500\.25|-96\.53/);
});

test("credit card BBPS reports show Inspay, never payout or pay-in details", () => {
  const row = { kind: "bbps", status: "PENDING", rawStatus: "PENDING", needsReconciliation: true };
  assert.equal(transactionDetail(row), "Inspay");
  assert.equal(reportStatus(row), "Pending review");
});

test("wallet CSV exports preserve zero, blank missing values, numeric precision and reject unsafe values", () => {
  const row = { kind: "bbps", status: "PENDING", rawStatus: "PENDING", amount: "100.00" };
  for (const [admin, field] of [[false, "walletDelta"], [true, "mainWalletBalance"]]) {
    for (const [value, expected] of [[null, ""], [undefined, ""], ["0.00", "0.00"], ["9999999999999999.99", "9999999999999999.99"], ["=1+2", ""], ["-1+2", ""]]) {
      const csv = reportCsv([{ ...row, [field]: value }], true, admin);
      const line = csv.split("\r\n")[1];
      assert.equal(line.slice(line.lastIndexOf(",") + 1), expected);
    }
  }
  assert.match(reportCsv([{...row, walletDelta: "96.53"}], true), /,96\.53$/);
  assert.match(reportCsv([{...row, walletDelta: "-96.53"}], true), /,-96\.53$/);
  // Missing historical balance may not fall back to net change.
  assert.match(reportCsv([{...row, walletDelta: "96.53"}], true, true), /,$/);
  assert.match(reportCsv([{...row, mainWalletBalance: "500.25"}], true), /,$/);
});

test("PG check status distinguishes verified settlement from unconfirmed provider results", () => {
  const requestId = "PG-12345";
  const result = { requestId, status: "PENDING", flagged: false, verificationResult: "VERIFIED" };
  assert.match(pgStatusCheckMessage(result, requestId), /PENDING/);
  assert.match(pgStatusCheckMessage({ ...result, status: "SUCCESS" }, requestId), /SUCCESS/);
  assert.match(pgStatusCheckMessage({ ...result, status: "FAILED" }, requestId), /FAILED/);
  assert.match(pgStatusCheckMessage({ ...result, status: "SUCCESS", settlementStatus: "AWAITING_RELEASE" }, requestId), /awaiting release/);
  assert.match(pgStatusCheckMessage({ ...result, flagged: true, status: "SUCCESS" }, requestId), /requires reconciliation/);
  for (const [verificationResult, expected] of [
    ["VERIFIED_NOT_APPLIED", /could not safely apply/],
    ["NOT_FOUND", /not a confirmed failure/],
    ["DEFERRED", /not due yet/],
    ["NOT_CHECKED", /No new provider verification/],
  ]) {
    const message = pgStatusCheckMessage({ ...result, providerStatus: "SUCCESS", verificationResult }, requestId);
    assert.match(message, expected);
    assert.doesNotMatch(message, /Recorded payment status: SUCCESS/);
  }
  assert.throws(() => pgStatusCheckMessage({ ...result, requestId: "other" }, requestId));
  assert.throws(() => pgStatusCheckMessage({ ...result, verificationResult: "UNKNOWN" }, requestId));
  assert.throws(() => pgStatusCheckMessage({ ...result, flagged: undefined, status: "SUCCESS" }, requestId));
});

test("admin Reports connects eligible PG action to the existing reconciliation API and fresh reads", () => {
  const page = readFileSync(new URL("../src/myapp/admin/components/AdminReportsPage.jsx", import.meta.url), "utf8");
  assert.match(page, /row.kind === "pg" && row.statusCheckAvailable === true/);
  assert.match(page, /actionRequest.current \|\| row.kind !== "pg"/);
  assert.ok(page.includes('/admin/operations/reconciliation/check-status/PG/'));
  assert.ok(page.includes('encodeURIComponent(row.requestId)'));
  assert.match(page, /group: "admin-reports"/);
  assert.match(page, /refreshAdminData\("admin-reports"\)/);
  assert.match(page, /View invoice/);
  assert.match(page, /Refund full debit/);
});
