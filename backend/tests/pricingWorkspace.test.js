import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertNoMonetaryCashback,
  comparePricingVersions,
  parseWorkspaceSave,
} from "../src/modules/scheme-management/pricingWorkspace.js";

test("B2C charge saves preserve explicit zero and reject monetary cashback or unapproved reward fields", () => {
  const revision = "a".repeat(64);
  const row = {
    operatorId: "1",
    charge: { type: "flat", value: "0" },
    commission: { type: "disabled" },
    instantCharge: null,
    coinsMultiplier: "0",
  };
  assert.deepEqual(
    parseWorkspaceSave({ revision, rows: [row] }).rows.get("1"),
    {
      charge: { type: "flat", value: "0.00" },
      cashback: { type: "disabled" },
      commission: { type: "disabled" },
      instantCharge: null,
      coinsMultiplier: "0.0000",
    },
  );
  assert.throws(
    () =>
      parseWorkspaceSave({
        revision,
        rows: [{ ...row, cashback: { type: "flat", value: "1" } }],
      }),
    {
      statusCode: 409,
      code: "SCHEME_CASHBACK_TRANSITION_REQUIRED",
    },
  );
  assert.throws(
    () => parseWorkspaceSave({ revision, rows: [{ ...row, rewardCoins: 0 }] }),
    { statusCode: 400 },
  );
  assert.throws(
    () => parseWorkspaceSave({ revision, rows: [{ ...row, coins: "10" }] }),
    { statusCode: 400 },
  );
  for (const coinsMultiplier of [
    "-1",
    "1.00001",
    "1e2",
    1,
    "100000000000000",
  ]) {
    assert.throws(
      () =>
        parseWorkspaceSave({ revision, rows: [{ ...row, coinsMultiplier }] }),
      { statusCode: 400 },
    );
  }
  assert.throws(
    () =>
      parseWorkspaceSave({
        revision,
        rows: [{ operatorId: "1", charge: row.charge }],
      }),
    { statusCode: 400 },
  );
  const { commission, ...withoutCommission } = row;
  assert.deepEqual(
    parseWorkspaceSave({ revision, rows: [withoutCommission] }).rows.get("1")
      .commission,
    { type: "disabled" },
  );
  assert.throws(
    () =>
      parseWorkspaceSave({
        revision,
        rows: [{ ...row, commission: { type: "percentage", value: "2" } }],
      }),
    { code: "COMMISSION_UNSUPPORTED" },
  );
  assert.throws(
    () =>
      parseWorkspaceSave({
        revision,
        rows: [
          { ...row, commission: { type: "percentage", value: "100.0001" } },
        ],
      }),
    { statusCode: 400 },
  );
  assert.throws(
    () =>
      parseWorkspaceSave({
        revision,
        rows: [{ ...row, instantCharge: { type: "slab", slabs: [] } }],
      }),
    { statusCode: 400 },
  );
  assert.throws(
    () =>
      assertNoMonetaryCashback(
        { cashback: { type: "disabled" } },
        { type: "percentage", value: "0.1000" },
      ),
    {
      statusCode: 409,
      code: "SCHEME_CASHBACK_TRANSITION_REQUIRED",
    },
  );
});

test("publication review detects commission and instant charge changes independently of service charge", () => {
  const previous = [
    {
      serviceId: "2",
      serviceName: "Service",
      status: 1,
      operatorId: "3",
      operatorName: "Operator",
      charge: { type: "flat", value: "1.00" },
      cashback: { type: "disabled" },
      commission: { type: "disabled" },
      instantCharge: null,
      coinsMultiplier: "0.0000",
    },
  ];
  const draft = [
    {
      ...previous[0],
      commission: { type: "flat", value: "2.00" },
      instantCharge: { type: "percentage", value: "0.5000" },
      coinsMultiplier: "0.5000",
    },
  ];
  const changes = comparePricingVersions(previous, draft);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].changes[0].from.commission, { type: "disabled" });
  assert.deepEqual(changes[0].changes[0].to.commission, {
    type: "flat",
    value: "2.00",
  });
  assert.equal(changes[0].changes[0].from.instantCharge, null);
  assert.deepEqual(changes[0].changes[0].to.instantCharge, {
    type: "percentage",
    value: "0.5000",
  });
  assert.equal(changes[0].changes[0].from.coinsMultiplier, "0.0000");
  assert.equal(changes[0].changes[0].to.coinsMultiplier, "0.5000");
});
