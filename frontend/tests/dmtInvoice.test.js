import assert from "node:assert/strict";
import test from "node:test";
import {
  dmtInvoiceMessage,
  dmtInvoicePath,
  dmtInvoiceStatus,
} from "../src/myapp/services/payout/transaction/dmtInvoice.js";

test("invoice path encodes the record ID and never invents a paid status", () => {
  assert.equal(
    dmtInvoicePath("123&status=SUCCESS"),
    "/user/payments/dmt/invoice?payoutId=123%26status%3DSUCCESS",
  );
  assert.equal(
    dmtInvoicePath("5", true),
    "/user/payments/dmt/invoice?payoutId=5&source=development",
  );
  assert.equal(dmtInvoiceStatus({ status: "PENDING" }), "PENDING");
  assert.match(dmtInvoiceMessage({ status: "PENDING" }), /not confirmed/);
  assert.equal(dmtInvoiceStatus({ status: "UNRECOGNIZED" }), "UNKNOWN");
  assert.match(dmtInvoiceMessage({ status: "UNKNOWN" }), /Do not submit/);
  assert.match(dmtInvoiceMessage({ status: "SUCCESS" }), /completed/);
});
