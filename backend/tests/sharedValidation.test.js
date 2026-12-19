import assert from "node:assert/strict";
import { test } from "node:test";
import { isIntegerInput } from "../src/utils/validationHelper.js";
import { serviceUnavailable } from "../src/modules/kyc/kyc.errors.js";

test("integer input preserves decimal query validation", () => {
  for (const input of [0, 10, -1, "0", "001", "123"]) {
    assert.equal(isIntegerInput(input), true);
  }
  for (const input of [null, undefined, true, [], ["1"], "", " 1", "-1", "1.5", "1e2", 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(isIntegerInput(input), false);
  }
});

test("KYC unavailable response retains its public status and error code", () => {
  const error = serviceUnavailable();
  assert.equal(error.statusCode, 503);
  assert.equal(error.message, "KYC service is temporarily unavailable");
  assert.equal(error.code, "SERVICE_UNAVAILABLE");
  assert.deepEqual(error.errors, []);
});
