import test from "node:test";
import assert from "node:assert/strict";
import { createBbpsAttempt, definiteBbpsRejection, validBbpsReceipt } from "../src/myapp/services/bbps/bbpsPaymentView.js";

const quote = { billAmount: "1000.00", serviceCharge: "50.00", customerPayable: "1050.00" };
const enquiryId = "12345678-1234-4123-8123-123456789abc";
const orderId = "12345678-1234-4123-8123-123456789def";
const result = { quote, enquiryId, expiresAt: "2030-01-01T00:00:00Z", paymentAvailable: true };
const input = { result, opcode: "TEST", mobile: "9999999999", card: "0012", key: "stable-attempt", now: 1000 };

test("payment requires server availability and an unexpired quote; no amount is submitted", () => {
  assert.deepEqual(createBbpsAttempt(input), {
    key: "stable-attempt", body: { enquiryId, opcode: "TEST", mobile: "9999999999", card: "0012" },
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
