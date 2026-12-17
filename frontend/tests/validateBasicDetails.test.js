import assert from "node:assert/strict";
import test from "node:test";
import { validateBasicDetails } from "../src/myapp/kyc/utils/validateBasicDetails.js";

test("requires legal name, phone, email and operating address", () => {
  assert.deepEqual(Object.keys(validateBasicDetails({})), [
    "fullName",
    "phone",
    "email",
    "shopAddress",
  ]);
});

test("accepts valid basic details and the existing address fallback", () => {
  assert.deepEqual(
    validateBasicDetails({
      fullName: "Example User",
      phone: "98765 43210",
      email: "user@example.test",
      address: "Example address",
    }),
    {},
  );
});
