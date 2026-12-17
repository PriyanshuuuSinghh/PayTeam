import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateTransferPricing,
  requireDmtPricing,
} from "../src/modules/scheme-management/transferPricing.js";

const version = { schemeId: "1", id: "2", versionNumber: 1 };
const flat = (value) => ({ type: "flat", value });
const disabled = { type: "disabled" };
const operators = [
  "DMT_ACCOUNT_VERIFY",
  "DMT_PAYOUT_1",
  "DMT_PAYOUT_2",
  "DMT_PAYOUT_3",
].map((code, i) => ({
  code,
  approved: true,
  pricing: {
    charge: flat(["4", "25", "26", "50"][i]),
    cashback: disabled,
    instantCharge: i ? flat(String(i)) : null,
  },
}));
const payout = (principal, instant = false, source = operators) =>
  calculateTransferPricing(version, source, {
    service: "DMT",
    principal,
    instant,
  });

test("DMT selects one inclusive operator at every paise boundary", () => {
  for (const principal of ["99.99", "100000.01"]) {
    assert.throws(() => payout(principal), { code: "DMT_SLAB_UNAVAILABLE" });
  }
  for (const [principal, slab, fee, total] of [
    ["100.00", 1, "2500", "12500"],
    ["10000.00", 1, "2500", "1002500"],
    ["10000.01", 2, "2600", "1002601"],
    ["50000.00", 2, "2600", "5002600"],
    ["50000.01", 3, "5000", "5005001"],
    ["100000.00", 3, "5000", "10005000"],
  ]) {
    const quote = payout(principal);
    assert.equal(quote.operatorCode, `DMT_PAYOUT_${slab}`);
    assert.equal(quote.chargePaise, fee);
    assert.equal(quote.pricingSubtotalPaise, total);
    assert.equal(
      payout(principal, true).instantChargePaise,
      String(slab * 100),
    );
  }
});

test("the verification event uses only the DMT verification operator", () => {
  const result = calculateTransferPricing(version, operators, {
    service: "ACCOUNT_VERIFY",
  });
  assert.equal(result.service, "DMT");
  assert.equal(result.event, "ACCOUNT_VERIFY");
  assert.equal(result.operatorCode, "DMT_ACCOUNT_VERIFY");
  assert.equal(result.pricingSubtotalPaise, "400");
  assert.throws(
    () =>
      calculateTransferPricing(version, operators, {
        service: "ACCOUNT_VERIFY",
        principal: "100",
      }),
    { code: "TRANSFER_PRICING_INVALID" },
  );
  assert.throws(
    () =>
      calculateTransferPricing(version, operators, {
        service: "DMT",
        principal: "100",
        instant: false,
        operatorCode: "DMT_ACCOUNT_VERIFY",
      }),
    { code: "TRANSFER_PRICING_INVALID" },
  );
});

test("DMT rejects missing, ambiguous and invalid required operator pricing", () => {
  for (const rows of [
    operators.slice(1),
    [...operators, operators[1]],
    [
      {
        ...operators[0],
        pricing: { ...operators[0].pricing, instantCharge: flat("1") },
      },
      ...operators.slice(1),
    ],
    [
      {
        ...operators[0],
        pricing: {
          ...operators[0].pricing,
          charge: { type: "percentage", value: "1" },
        },
      },
      ...operators.slice(1),
    ],
  ])
    assert.throws(() => requireDmtPricing(rows), {
      code: "TRANSFER_PRICING_REQUIRED",
    });
});
