import assert from "node:assert/strict";
import { test } from "node:test";
import { calculatePricing } from "./pricingEngine.js";
import { parsePricing } from "./schemePricing.validator.js";

const disabled = { type: "disabled" };
const price = (amount, charge, cashback = disabled) => calculatePricing(amount, parsePricing({ charge, cashback }));

test("pricing uses exact bigint arithmetic and rounds fractional paise half up", () => {
  const charge = { type: "percentage", value: "12.5000" };
  assert.equal(price(3n, charge).chargePaise, "0");
  assert.equal(price(4n, charge).chargePaise, "1");
  assert.equal(price(12n, charge).chargePaise, "2");
  assert.deepEqual(price(999_999_999_999n, { type: "percentage", value: "100" }, { type: "flat", value: "0.01" }), {
    currency: "INR", rounding: "HALF_UP_TO_PAISE", amountPaise: "999999999999", chargePaise: "999999999999",
    cashbackPaise: "1", payablePaise: "1999999999998",
  });
});

test("slab upper boundaries are inclusive and min/max clamp each rounded rule independently", () => {
  const charge = { type: "slab", minimum: "1", maximum: "7", slabs: [
    { upTo: "100.00", type: "flat", value: "0.25" },
    { upTo: "200.00", type: "percentage", value: "20" },
    { upTo: null, type: "flat", value: "6.50" },
  ] };
  const cashback = { type: "percentage", value: "5", maximum: "2" };
  assert.equal(price(10_000n, charge, cashback).chargePaise, "100");
  assert.equal(price(10_001n, charge, cashback).chargePaise, "700");
  assert.equal(price(20_000n, charge, cashback).chargePaise, "700");
  const above = price(20_001n, charge, cashback);
  assert.equal(above.chargePaise, "650");
  assert.equal(above.cashbackPaise, "200");
  assert.equal(above.payablePaise, "20651");
  assert.equal(price(100n, { type: "flat", value: "2", maximum: "0" }).chargePaise, "0");
  assert.throws(() => price(100n, { ...charge, minimum: "8" }), { statusCode: 400 });
  assert.throws(() => price(100n, { ...disabled, maximum: "1" }), { statusCode: 400 });
});
