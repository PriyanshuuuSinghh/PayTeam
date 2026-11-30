import assert from "node:assert/strict";
import { test } from "node:test";
import { assertChargeOnly, parseWorkspaceSave } from "./pricingWorkspace.js";

test("B2C charge saves preserve explicit zero and reject monetary cashback or unapproved reward fields", () => {
  const revision = "a".repeat(64);
  const row = { operatorId: "1", charge: { type: "flat", value: "0" } };
  assert.deepEqual(parseWorkspaceSave({ revision, rows: [row] }).rows.get("1"), {
    charge: { type: "flat", value: "0.00" }, cashback: { type: "disabled" },
  });
  assert.throws(() => parseWorkspaceSave({ revision, rows: [{ ...row, cashback: { type: "flat", value: "1" } }] }), {
    statusCode: 409, code: "SCHEME_CASHBACK_TRANSITION_REQUIRED",
  });
  assert.throws(() => parseWorkspaceSave({ revision, rows: [{ ...row, rewardCoins: 0 }] }), { statusCode: 400 });
  assert.throws(() => assertChargeOnly({ cashback: { type: "disabled" } }, { type: "percentage", value: "0.1000" }), {
    statusCode: 409, code: "SCHEME_CASHBACK_TRANSITION_REQUIRED",
  });
});
