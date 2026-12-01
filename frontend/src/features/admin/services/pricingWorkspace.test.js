import assert from "node:assert/strict";
import { test } from "node:test";
import { describePricing, newOperatorPricing, newRule, operatorPricingPayload, pricingPayload, validCoinsMultiplier } from "./pricingWorkspace.js";

test("missing pricing remains explicit and disabled pricing is deliberate", () => {
  assert.equal(describePricing(newRule("")), "Not configured");
  assert.deepEqual(pricingPayload(newRule("disabled")), { type: "disabled" });
  assert.equal(describePricing({ type: "flat", value: "0.00" }), "₹0.00");
});

test("slab payloads preserve exact decimal limits and display the reviewed upper boundary", () => {
  const rule = pricingPayload({ type: "slab", minimum: "0.00", maximum: "", slabs: [
    { upTo: "100.25", type: "flat", value: "1.20" }, { upTo: "", type: "percentage", value: "0.1250" },
  ] });
  assert.equal(rule.slabs.at(-1).upTo, null);
  assert.equal(Object.hasOwn(rule, "maximum"), false);
  assert.equal(describePricing(rule), "from ₹0 to ₹100.25: ₹1.20 · above ₹100.25: 0.1250% · Min ₹0.00");
});

test("commission and instant charge keep independent operator defaults and serialize separately", () => {
  const first = newOperatorPricing();
  const second = newOperatorPricing();
  first.commission = { type: "percentage", value: "2" };
  first.charge = { type: "flat", value: "3.00" };
  first.instantCharge = { type: "flat", value: "1.25" };
  assert.deepEqual(second, { charge: { type: "" }, commission: { type: "disabled" }, instantCharge: { type: "disabled" }, coinsMultiplier: "0.0000" });
  assert.deepEqual(operatorPricingPayload(first), {
    charge: { type: "flat", value: "3.00" }, commission: { type: "percentage", value: "2" },
    instantCharge: { type: "flat", value: "1.25" }, coinsMultiplier: "0.0000",
  });
  assert.deepEqual(operatorPricingPayload(second), {
    charge: { type: "" }, commission: { type: "disabled" }, instantCharge: null, coinsMultiplier: "0.0000",
  });
});

test("No Charge, Flat, and Percentage remain independent across service, commission, and instant charge", () => {
  const pricing = newOperatorPricing();
  pricing.charge = { type: "percentage", value: "1.5" };
  pricing.commission = { type: "disabled" };
  pricing.instantCharge = { type: "flat", value: "2.25" };

  assert.deepEqual(operatorPricingPayload(pricing), {
    charge: { type: "percentage", value: "1.5" },
    commission: { type: "disabled" },
    instantCharge: { type: "flat", value: "2.25" },
    coinsMultiplier: "0.0000",
  });

  pricing.charge = { type: "disabled" };
  pricing.commission = { type: "percentage", value: "2" };
  pricing.instantCharge = { type: "disabled" };
  assert.deepEqual(operatorPricingPayload(pricing), {
    charge: { type: "disabled" },
    commission: { type: "percentage", value: "2" },
    instantCharge: null,
    coinsMultiplier: "0.0000",
  });
});

test("Coins multipliers allow zero and positive decimals independently per operator", () => {
  const first = newOperatorPricing();
  const second = newOperatorPricing();
  first.coinsMultiplier = "0.5";
  second.coinsMultiplier = "1.25";
  assert.deepEqual([first.coinsMultiplier, second.coinsMultiplier], ["0.5", "1.25"]);
  assert.equal(operatorPricingPayload(first).coinsMultiplier, "0.5");
  for (const value of ["0", "0.5", "1", "1.25", "2", "99999999999999.9999"]) assert.equal(validCoinsMultiplier(value), true);
  for (const value of ["-1", "1.00001", "1e2", "", "01", "100000000000000"]) assert.equal(validCoinsMultiplier(value), false);
});
