import test from "node:test";
import assert from "node:assert/strict";
import { dmtInvoiceDocument } from "../src/myapp/services/payout/transaction/dmtInvoice.js";
import { adminInvoiceDocument } from "../src/myapp/reports/reportFormatting.js";

const payout = { payoutId: "7", request_id: "PAYOUT-123", amount: "1000.00", totalDebit: "1050.00", status: "SUCCESS", providerReference: "PROVIDER-123", utr: "BANK-123" };

test("payout invoice uses provider transaction reference separately from payout and PayTeam IDs", () => {
  const doc = dmtInvoiceDocument(payout, { name: "Test customer", mobile: "9999999999" });
  assert.equal(doc.status, "SUCCESS");
  assert.equal(doc.gatewayId, "PROVIDER-123");
  assert.equal(doc.reference, "PAYOUT-123");
  assert.equal(Object.fromEntries(doc.details)["Payout ID"], "7");
  assert.equal(Object.fromEntries(doc.details)["Bank reference (UTR)"], "BANK-123");
  assert.equal(Object.fromEntries(doc.charges)["Original quoted wallet debit"], "₹1,050.00");
  assert.equal(doc.amount, "₹1,000.00");
  assert.equal(doc.date, "Date unavailable");
});

test("payout pending and uncertain states do not confirm transfer, and historical development payouts do not claim a debit", () => {
  for (const status of ["PENDING", "FAILED", "CANCELLED", "UNKNOWN"]) {
    const doc = dmtInvoiceDocument({ ...payout, status, providerReference: undefined });
    assert.equal(doc.status, status);
    assert.equal(doc.gatewayId, "Not issued");
    assert.match(doc.footer, /not proof/);
  }
  const review = dmtInvoiceDocument({ ...payout, reconciliation_required: true });
  assert.equal(review.status, "UNKNOWN");
  assert.match(review.notice, /uncertain/);
  const development = dmtInvoiceDocument({ ...payout, developmentUnfunded: true });
  assert.match(development.notice, /No PayTeam wallet funds were held or debited/);
  assert.equal(Object.hasOwn(Object.fromEntries(development.charges), "Original quoted wallet debit"), false);
});

const adminRow = { kind: "bbps", customerName: "Test customer", customerId: "19", requestId: "BILL-1", principal: "1000.00", total: "1050.00", serviceCharge: "50.00", rawStatus: "SUCCESS", status: "SUCCESS", createdAt: "2026-12-21T09:06:32Z", providerReference: "PROVIDER-1", bankReference: "BANK-1", walletDelta: "-1050.00", coinsCredited: "1000.000000" };

test("admin invoice displays the transaction owner, actual posted movement and distinct references", () => {
  const doc = adminInvoiceDocument(adminRow);
  assert.equal(doc.status, "SUCCESS");
  assert.equal(doc.gatewayId, "PROVIDER-1");
  assert.equal(doc.reference, "BILL-1");
  assert.equal(Object.fromEntries(doc.account)["Customer ID"], "19");
  assert.equal(Object.fromEntries(doc.details)["Operator / bank ref."], "BANK-1");
  assert.equal(doc.settlement, "Bill payment confirmed");
  assert.equal(Object.fromEntries(doc.charges)["Net posted main wallet movement"], "−₹1,050.00");
  assert.equal(doc.totalAmount, "₹1,050.00");
  assert.match(doc.date, /IST$/);
});

test("admin receipts preserve refunded and unresolved outcomes without inventing ledger movements", () => {
  const refund = adminInvoiceDocument({ ...adminRow, rawStatus: "REFUNDED", status: "FAILED", walletDelta: "0.00" });
  assert.equal(refund.status, "REFUNDED");
  assert.equal(refund.settlement, "Full debit returned to main wallet");
  assert.equal(Object.fromEntries(refund.charges)["Net posted main wallet movement"], "₹0.00");
  assert.equal(Object.fromEntries(refund.charges)["Original wallet debit"], "₹1,050.00");
  const pending = adminInvoiceDocument({ ...adminRow, kind: "pg", rawStatus: "SUCCESS", needsReconciliation: true, walletDelta: null });
  assert.equal(pending.status, "PENDING");
  assert.equal(pending.settlement, "—");
  assert.match(pending.footer, /not proof/);
});

test("admin PG receipt uses exactly the customer checkout invoice projection", () => {
  const payment = { gateway: "SILVER_PG_2", request_id: "PG-1", providerOrderId: "NIXA-1",
    status: "SUCCESS", settlementStatus: "AWAITING_RELEASE", settlementType: "T_PLUS_1",
    amount: "1000.00", walletCredit: "980.00", serviceCharge: "20.00", walletCredited: false };
  const doc = adminInvoiceDocument({ kind: "pg", payment, customerId: "19",
    customerName: "Test customer", customerMobile: "9999999999", walletDelta: null });
  assert.equal(doc.gatewayId, "NIXA-1");
  assert.equal(doc.reference, "PG-1");
  assert.equal(doc.amount, "₹1,000.00");
  assert.equal(Object.fromEntries(doc.account).Mobile, "9999999999");
  assert.equal(Object.fromEntries(doc.charges)["Expected wallet credit"], "₹980.00");
  assert.match(doc.settlement, /T\+1 holding period/);
  assert.equal(doc.status, "SUCCESS");
});
