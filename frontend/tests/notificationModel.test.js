import assert from "node:assert/strict";
import test from "node:test";
import {
  notificationPayload,
  notificationReadProgress,
  notificationSeverities,
} from "../src/myapp/admin/operations/notificationModel.js";

const draft = {
  clientKey: "a-key",
  title: " Maintenance ",
  message: " Service update ",
  audience: "CUSTOMER",
  customer: "35",
};

test("targeted notification builds the existing informational publish payload", () => {
  const expected = {
    clientKey: draft.clientKey,
    title: "Maintenance",
    body: "Service update",
    severity: "INFO",
    audience: "CUSTOMER",
    customerId: "35",
  };
  assert.deepEqual(notificationPayload(draft), expected);
  assert.deepEqual(notificationPayload(draft), expected);
});

test("all-active notification excludes a previously entered customer ID", () => {
  assert.deepEqual(notificationPayload({ ...draft, audience: "ALL_ACTIVE" }), {
    ...notificationPayload(draft),
    audience: "ALL_ACTIVE",
    customerId: null,
  });
});

test("invalid targeted IDs, unsupported audiences and empty or invalid messages cannot be sent", () => {
  for (const customer of ["", "0", "01", "abc", "18446744073709551616"]) {
    assert.equal(notificationPayload({ ...draft, customer }), null);
  }
  assert.equal(
    notificationPayload({ ...draft, customer: "18446744073709551615" })
      .customerId,
    "18446744073709551615",
  );
  for (const changes of [
    { title: " " },
    { title: "x".repeat(121) },
    { message: " " },
    { message: "x".repeat(1001) },
    { message: "a\0b" },
    { audience: "ADMIN" },
  ]) {
    assert.equal(notificationPayload({ ...draft, ...changes }), null);
  }
});

test("all supported notification severities are preserved in the publish payload", () => {
  for (const [severity] of notificationSeverities) {
    assert.equal(
      notificationPayload({ ...draft, severity }).severity,
      severity,
    );
    assert.equal(
      notificationPayload({ ...draft, severity, audience: "ALL_ACTIVE" })
        .severity,
      severity,
    );
  }
  assert.equal(notificationPayload({ ...draft, severity: "INVALID" }), null);
  assert.equal(notificationPayload({ ...draft, severity: null }), null);
});

test("read progress uses persisted counts and handles strings, zero and near-complete delivery", () => {
  for (const [read, total, percent] of [
    [82, 100, 82],
    ["64", "100", 64],
    [0, 1, 0],
    [1, 1, 100],
    [0, 0, 0],
    [1, 3, 33],
    [9999, 10000, 99],
    [10000, 10000, 100],
  ]) {
    assert.deepEqual(notificationReadProgress(read, total), {
      read: Number(read),
      total: Number(total),
      percent,
    });
  }
});

test("unavailable or inconsistent read counts do not produce misleading progress", () => {
  for (const [read, total] of [
    [undefined, 1],
    [null, 2],
    [1, undefined],
    [3, 2],
    [1, 0],
    [-1, 2],
    [0.5, 2],
    ["", 1],
    ["foo", 1],
    [true, 1],
    [0, Infinity],
    ["9007199254740992", "9007199254740992"],
  ]) {
    assert.equal(notificationReadProgress(read, total), null);
  }
});
