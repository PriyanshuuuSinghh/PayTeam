import assert from "node:assert/strict";
import { test } from "node:test";
import { describePricing, newRule, pricingPayload } from "./pricingWorkspace.js";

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
