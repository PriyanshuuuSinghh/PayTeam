import assert from "node:assert/strict";
import { test } from "node:test";
import {
  invoiceStatus,
  invoiceSettlement,
  invoicePath,
  invoiceIsFinal,
  invoiceCanVerify,
  assertInvoiceResponse,
  invoiceVerificationRetryAt,
  invoiceReadDelay,
  invoiceLines,
  invoiceNotice,
  invoiceDocument,
  invoiceMoney,
} from "../src/myapp/services/add-money/payinInvoice.js";
const base = { request_id: "PG5-invoice-123", amount: "12.00", settlementType: "T_PLUS_1" };

test("read-only invoices remain pending without provider verification or retries", () => {
  for (const status of ["INITIATED", "PENDING"]) {
    const row = { ...base, status, canVerify: false, verificationRetryAfterSeconds: 10 };
    assert.equal(invoiceStatus(row), "PENDING");
    assert.equal(invoiceCanVerify(row), false);
    assert.equal(invoiceVerificationRetryAt(row), 0);
  }
});

test("TXN/unknown/cancelled checkout without verified terminal status stays pending", () => {
  for (const status of ["INITIATED", "PENDING", "TXN", "TXF", undefined]) {
    const row = { ...base, status };
    assert.equal(invoiceStatus(row), "PENDING");
    assert.equal(invoiceIsFinal(row), false);
    assert.ok(invoiceLines(row).includes("This invoice is not proof of a completed payment."));
  }
  assert.equal(invoiceCanVerify({ ...base, status: "PENDING" }), true);
  assert.equal(invoiceCanVerify({ ...base, status: "INITIATED" }), true);
});
test("verified failure and reversal stay distinct from pending", () => {
  for (const status of ["FAILED", "REVERSED"]) {
    const row = { ...base, status };
    assert.equal(invoiceStatus(row), status);
    assert.equal(invoiceIsFinal(row), true);
    assert.equal(invoiceSettlement(row), "Not credited");
  }
});
test("existing held successful payment shows success without promising wallet credit", () => {
  const row = {
    ...base,
    status: "PENDING",
    providerStatus: "SUCCESS",
    settlementStatus: "HELD",
    reconciliation_required: true,
  };
  assert.equal(invoiceStatus(row), "SUCCESS");
  assert.equal(invoiceSettlement(row), "Held for reconciliation");
  assert.equal(invoiceCanVerify(row), false);
  assert.ok(invoiceLines(row).includes("Payment confirmed; wallet credit is not confirmed."));
  assert.ok(!invoiceLines(row).some((line) => line.startsWith("Wallet credit: INR")));
});
test("successful T+1 invoice distinguishes waiting for funds from credited wallet", () => {
  const row = {
    ...base,
    status: "SUCCESS",
    settlementStatus: "AWAITING_FUNDS",
    walletCredit: "11.50",
    serviceCharge: "0.50",
    instantCharge: "0.00",
  };
  assert.equal(invoiceSettlement(row), "Awaiting settlement funds");
  assert.ok(invoiceLines(row).includes("Expected wallet credit: INR 11.50"));
  assert.ok(!invoiceLines(row).some((line) => line.startsWith("Instant charge:")));
  assert.equal(invoiceSettlement({ ...row, settlementStatus: "SETTLED" }), "Wallet credited");
});
test("instant invoice uses exact server charges and credit; references are encoded", () => {
  const row = {
    ...base,
    status: "SUCCESS",
    settlementType: "INSTANT",
    settlementStatus: "SETTLED",
    serviceCharge: "0.50",
    instantCharge: "0.20",
    walletCredit: "11.30",
  };
  const lines = invoiceLines(row);
  assert.ok(lines.includes("Instant charge: INR 0.20"));
  assert.ok(lines.includes("Wallet credit: INR 11.30"));
  assert.equal(
    invoicePath("PG5-abc&status=SUCCESS"),
    "/user/payments/invoice?requestId=PG5-abc%26status%3DSUCCESS",
  );
});

test("provider-confirmed T+1 invoice displays automatic holding period rather than unavailable funds", () => {
  const row = {
    ...base,
    status: "SUCCESS",
    settlementStatus: "AWAITING_RELEASE",
    walletCredit: "11.50",
    walletCredited: false,
  };
  assert.equal(invoiceStatus(row), "SUCCESS");
  assert.equal(invoiceSettlement(row), "T+1 holding period — awaiting automatic release");
  assert.equal(invoiceIsFinal(row), true);
  assert.ok(invoiceLines(row).includes("Expected wallet credit: INR 11.50"));
  assert.equal(
    invoiceSettlement({ ...row, settlementStatus: "SETTLED", walletCredited: true }),
    "Wallet credited",
  );
});

test("unsettled instant payment is pending even after provider success", () => {
  const row = {
    ...base,
    gateway: "SILVER_PG_3",
    status: "SUCCESS",
    providerStatus: "SUCCESS",
    settlementType: "INSTANT",
    settlementStatus: "HELD",
    walletCredited: false,
    reconciliation_required: true,
  };
  assert.equal(invoiceStatus(row), "PENDING");
  assert.equal(invoiceSettlement(row), "Held for reconciliation");
  assert.equal(invoiceCanVerify(row), false);
  assert.ok(invoiceLines(row).includes("Gateway: Nixa Silver 3"));
  assert.ok(invoiceLines({ ...row, gateway: "SILVER_PG_2" }).includes("Gateway: Nixa Silver 2"));
  assert.equal(
    invoiceStatus({
      ...row,
      settlementStatus: "SETTLED",
      walletCredited: true,
      reconciliation_required: false,
    }),
    "SUCCESS",
  );
});

test("Premium 3 invoice uses the existing status rules and correct gateway name", () => {
  const row = { ...base, gateway: "PREMIUM_PG_3", status: "PENDING" };
  assert.equal(invoiceStatus(row), "PENDING");
  assert.ok(invoiceLines(row).includes("Gateway: Nixa Premium 3"));
});

test("uncertain invoice has one truthful status notice without claiming failure or credit", () => {
  assert.match(
    invoiceNotice({
      ...base,
      status: "INITIATED",
      reconciliation_required: true,
      verificationPending: true,
    }),
    /Checkout creation could not be confirmed/,
  );
  assert.match(
    invoiceNotice({ ...base, status: "INITIATED", providerLookup: "NOT_FOUND" }),
    /cannot locate/,
  );
  assert.match(
    invoiceNotice({ ...base, status: "PENDING", verificationPending: true }),
    /verification is pending/,
  );
  assert.equal(invoiceNotice({ ...base, status: "FAILED" }), null);
  assert.match(
    invoiceNotice({
      ...base,
      status: "SUCCESS",
      settlementStatus: "HELD",
      reconciliation_required: true,
    }),
    /held for reconciliation/,
  );
});

test("invoice uses provider order ID exactly once, separate from PayTeam reference and bank UTR", () => {
  const payment = {
    ...base,
    transactionId: "999",
    providerOrderId: "PG-ORDER-123",
    bankReference: "UTR-456",
    gateway: "SILVER_PG_2",
    status: "SUCCESS",
    settlementStatus: "SETTLED",
    walletCredit: "11.50",
    coinsEarned: "12.000000",
  };
  const doc = invoiceDocument(payment, { name: "Test customer", mobile: "+919999999999" });
  assert.equal(doc.gatewayId, "PG-ORDER-123");
  assert.equal(doc.reference, base.request_id);
  assert.equal(doc.status, "SUCCESS");
  assert.equal(doc.totalLabel, "Total paid");
  assert.equal(doc.details.find(([label]) => label === "Bank reference (UTR)")[1], "UTR-456");
  assert.equal(JSON.stringify(doc).split("PG-ORDER-123").length, 2);
  assert.ok(!JSON.stringify(doc).includes('"999"'));
  assert.deepEqual(doc.account, [
    ["Name", "Test customer"],
    ["Mobile", "+919999999999"],
  ]);
  assert.deepEqual(doc.charges, [
    ["Wallet credit", "₹11.50"],
    ["Coins earned", "12"],
  ]);
  assert.equal(invoiceMoney("50008.00"), "₹50,008.00");
  assert.equal(invoiceMoney("12345678.90"), "₹1,23,45,678.90");
});
test("pending and failed invoices never substitute local IDs or claim wallet credit", () => {
  for (const status of ["INITIATED", "PENDING", "FAILED", "REVERSED"]) {
    const doc = invoiceDocument({
      ...base,
      status,
      transactionId: "987654321",
      walletCredit: "11.50",
      coinsEarned: "12",
    });
    assert.equal(doc.gatewayId, "Not issued");
    assert.equal(doc.totalLabel, "Requested amount");
    assert.deepEqual(doc.charges, []);
    assert.ok(!JSON.stringify(doc).includes("987654321"));
  }
  const failed = invoiceDocument({ ...base, status: "FAILED", providerOrderId: "PG-FAIL-1" });
  assert.equal(failed.gatewayId, "PG-FAIL-1");
  assert.equal(failed.status, "FAILED");
});

 test("invoice response belongs to the requested order and retry waits for the server deadline", () => {
  const row = { ...base, status: "INITIATED", verificationRetryAfterSeconds: 90 };
  assert.equal(assertInvoiceResponse(row, base.request_id), row);
  assert.throws(() => assertInvoiceResponse(row, "different-order"), /Invalid payment status response/);
  assert.throws(() => assertInvoiceResponse(null, base.request_id), /Invalid payment status response/);
  assert.equal(invoiceCanVerify(null), false);
  assert.equal(invoiceVerificationRetryAt(row, 1000), 91000);
  for (const seconds of [undefined, 0, -1, 121, "90", NaN]) {
    assert.equal(invoiceVerificationRetryAt({ ...row, verificationRetryAfterSeconds: seconds }, 1000), 0);
  }
  assert.equal(invoiceVerificationRetryAt({ ...row, status: "SUCCESS", walletCredited: true }, 1000), 0);
});

test("invoice reads are bounded and respect a deferred verification deadline", () => {
  assert.equal(invoiceReadDelay(120000, 0, 0), 30000);
  assert.equal(invoiceReadDelay(120000, 12000, 0), 12000);
  assert.equal(invoiceReadDelay(120000, 0, 100000), null);
  assert.equal(invoiceReadDelay(120000, 0, 120000), null);
  assert.equal(invoiceReadDelay(120000, 120000, 110000), 10000);
});
