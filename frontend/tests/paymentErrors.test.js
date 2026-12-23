import assert from "node:assert/strict";
import test from "node:test";
import { blocksAutomaticPaymentRetry, gatewayErrorMessage, paymentErrorMessage } from "../src/myapp/services/add-money/paymentErrors.js";

test("gateway authorization errors identify KYC or configuration without suggesting a price retry", () => {
  for (const [status, code, message] of [
    [403, "FINANCIAL_KYC_REQUIRED", /approved KYC/],
    [403, "PG5_CUSTOMER_INELIGIBLE", /assigned scheme/],
    [403, "FORBIDDEN", /approved KYC/],
    [503, "FINANCIAL_KYC_CONFIG_INVALID", /checks are unavailable/],
    [401, "UNAUTHORIZED", /sign in/i],
  ]) {
    const text = gatewayErrorMessage({ response: { status, data: { code, message: "private" } } });
    assert.match(text, message);
    assert.equal(blocksAutomaticPaymentRetry({ response: { status, data: { code } } }), true);
    assert.doesNotMatch(text, /refresh published charges|private/i);
  }
});

test("payment errors use safe messages without echoing provider details", () => {
  const error = {
    response: {
      data: {
        code: "PG5_RECONCILIATION_REQUIRED",
        reason: "unknown private provider detail",
      },
    },
  };
  const message = paymentErrorMessage(error);
  assert.match(message, /Check its status before retrying/);
  assert.doesNotMatch(message, /private provider detail/);
});

test("an uncertain initiation is not described as a failed payment", () => {
  const message = paymentErrorMessage({ code: "ERR_NETWORK" });
  assert.match(message, /recover any saved attempt/);
});
