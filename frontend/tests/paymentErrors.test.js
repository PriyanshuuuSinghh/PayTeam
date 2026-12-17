import assert from "node:assert/strict";
import test from "node:test";
import { paymentErrorMessage } from "../src/myapp/services/add-money/paymentErrors.js";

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
