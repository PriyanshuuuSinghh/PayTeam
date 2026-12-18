import assert from "node:assert/strict";
import test from "node:test";
import { resolveAddMoneyAvailability } from "../src/myapp/services/add-money/addMoneyAvailability.js";

const statuses = [
  "approved",
  "loading",
  "error",
  "submitted",
  "under_review",
  "rejected",
  "pending",
  undefined,
];

test("Add Money is unavailable for every KYC state", () => {
  for (const status of statuses) {
    const state = resolveAddMoneyAvailability(status);
    assert.equal(
      state.available,
      false,
      `status ${status} must not enable Add Money`,
    );
    assert.equal(typeof state.title, "string");
    assert.ok(state.title.length > 0);
    assert.equal(typeof state.message, "string");
    assert.ok(state.message.length > 0);
    assert.equal(typeof state.showKycLink, "boolean");
  }
});

test("unconfirmed verification does not imply pending payment or success", () => {
  for (const status of ["loading", "error"]) {
    const state = resolveAddMoneyAvailability(status);
    assert.equal(state.reason, "VERIFICATION_UNCONFIRMED");
    assert.match(state.message, /remain unavailable/i);
    assert.equal(state.showKycLink, false);
  }
});

test("approved KYC still reflects the unmounted customer payment capability", () => {
  const state = resolveAddMoneyAvailability("approved");
  assert.equal(state.reason, "CAPABILITY_DISABLED");
  assert.match(state.message, /not enabled/i);
  assert.match(state.message, /No money will be moved/i);
  assert.equal(state.showKycLink, false);
});

test("incomplete verification directs customers to KYC without enabling payments", () => {
  for (const status of [
    "submitted",
    "under_review",
    "rejected",
    "pending",
    undefined,
  ]) {
    const state = resolveAddMoneyAvailability(status);
    assert.equal(state.available, false);
    assert.equal(state.showKycLink, true);
  }
});
