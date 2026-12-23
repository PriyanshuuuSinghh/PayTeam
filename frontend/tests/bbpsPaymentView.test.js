import test from "node:test";
import assert from "node:assert/strict";
import { createBbpsAttempt, definiteBbpsRejection, validBbpsReceipt, canReviewBbpsAmount, normalizeBbpsAmount, bbpsInvoiceDocument } from "../src/myapp/services/bbps/bbpsPaymentView.js";

const quote = { billAmount: "1000.00", serviceCharge: "50.00", customerPayable: "1050.00" };
const enquiryId = "12345678-1234-4123-8123-123456789abc";
const orderId = "12345678-1234-4123-8123-123456789def";
const result = { quote, enquiryId, expiresAt: "2030-01-01T00:00:00Z", paymentAvailable: true };
const input = { result, amount: "1000", opcode: "TEST", mobile: "9999999999", card: "0012", key: "stable-attempt", now: 1000 };

test("payment requires server availability and an unexpired quote matching the selected amount", () => {
  assert.deepEqual(createBbpsAttempt(input), {
    key: "stable-attempt", body: { enquiryId, opcode: "TEST", mobile: "9999999999", card: "0012", amount: "1000.00", expectedCustomerPayable: "1050.00" },
  });
  for (const value of [{ ...result, paymentAvailable: false }, { ...result, paymentAvailable: undefined }, { ...result, expiresAt: "1970-01-01" }, { ...result, quote: null }])
    assert.equal(createBbpsAttempt({ ...input, result: value }), null);
});

test("PAN is sent only when the backend requires it", () => {
  assert.equal(createBbpsAttempt({ ...input, result: { ...result, panRequired: true }, pan: "bad" }), null);
  assert.equal(createBbpsAttempt({ ...input, result: { ...result, panRequired: true }, pan: "AAAAA1234A" }).body.pan, "AAAAA1234A");
  assert.equal(Object.hasOwn(createBbpsAttempt({ ...input, pan: "AAAAA1234A" }).body, "pan"), false);
});

test("only known pre-debit rejection codes unlock a first attempt", () => {
  assert.match(definiteBbpsRejection("BBPS_INSUFFICIENT_WALLET"), /Insufficient/);
  for (const code of [undefined, "BBPS_ORDER_EXISTS", "BBPS_ORDER_UNAVAILABLE", "__proto__"])
    assert.equal(definiteBbpsRejection(code), null);
});

test("receipt must match the reviewed amounts and requested order; unknown outcomes are never success", () => {
  const receipt = { ...quote, orderId, status: "PENDING" };
  assert.equal(validBbpsReceipt(receipt, orderId, quote), true);
  assert.equal(validBbpsReceipt({ ...receipt, status: "SUCCESS" }, orderId, quote), true);
  assert.equal(validBbpsReceipt({ ...receipt, status: "FAILED" }, orderId, quote), true);
  assert.equal(validBbpsReceipt({ ...receipt, customerPayable: "1061.80" }, orderId, quote), false);
  assert.equal(validBbpsReceipt(receipt, enquiryId, quote), false);
  assert.equal(validBbpsReceipt({ ...receipt, status: "REFUNDED" }, orderId, quote), true);
  assert.equal(validBbpsReceipt({ ...receipt, status: "UNKNOWN" }, orderId, quote), false);
  assert.equal(validBbpsReceipt(null), false);
});

test("changed amounts require a newly reviewed quote and obey the displayed bounds", () => {
  assert.equal(createBbpsAttempt({ ...input, amount: "100" }), null);
  assert.equal(normalizeBbpsAmount("100.1"), "100.10");
  assert.equal(normalizeBbpsAmount("100.001"), null);
  const limits = { minimum: "100.00", maximum: "42574.59" };
  assert.equal(canReviewBbpsAmount("100", limits), true);
  assert.equal(canReviewBbpsAmount("42574.59", limits), true);
  assert.equal(canReviewBbpsAmount("42574.60", limits), false);
  assert.equal(canReviewBbpsAmount("99.99", limits), false);
});

test("BBPS invoice keeps bill amount, service charge and actual wallet debit separate", () => {
  const doc = bbpsInvoiceDocument({
    ...quote, orderId, status: "SUCCESS", createdAt: "2026-12-21T09:06:32Z",
    completedAt: "2026-12-21T09:08:04Z", providerReference: "provider-123",
    bankReference: "bank-456", coinsCredited: "1000.000000",
  }, {name: "Test customer", mobile: "9999999999"});
  assert.equal(doc.amount, "₹1,000.00");
  assert.equal(doc.totalAmount, "₹1,050.00");
  assert.equal(doc.totalLabel, "Total wallet debit");
  assert.equal(doc.gatewayId, "provider-123");
  assert.equal(doc.reference, orderId);
  assert.equal(Object.fromEntries(doc.details)["Operator / bank ref."], "bank-456");
  assert.equal(Object.fromEntries(doc.charges)["PayTeam service charge"], "₹50.00");
  assert.equal(Object.fromEntries(doc.charges)["Coins credited"], "1000");
  assert.match(doc.date, /IST$/);
  assert.equal(doc.notice, null);
});

test("pending, failed and refunded invoices never claim a successful bill payment", () => {
  for (const status of ["PENDING", "FAILED", "REFUNDED"]) {
    const doc = bbpsInvoiceDocument({...quote, orderId, status, coinsCredited:"0.000000"});
    assert.equal(doc.status, status);
    assert.equal(doc.totalAmount, "₹1,050.00");
    assert.equal(doc.gatewayId, "Not issued");
    assert.match(doc.footer, /not proof/);
    assert.notEqual(doc.settlement, "Bill payment confirmed");
    assert.ok(doc.notice);
    if (status === "REFUNDED") {
      assert.equal(doc.totalLabel, "Total refunded");
      assert.equal(Object.fromEntries(doc.charges)["Original wallet debit"], "₹1,050.00");
    }
  }
});
