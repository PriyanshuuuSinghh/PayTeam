import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isRoundAmount,
  nearbyAmounts,
  withinAmountLimits,
} from "../src/myapp/services/add-money/amountOptions.js";
test("round amounts yield five unique nearby positive non-round alternatives", () => {
  for (const amount of ["100", "1000", "1000.00", "9999999990"]) {
    const options = nearbyAmounts(amount, () => 0.5);
    assert.equal(options.length, 5);
    assert.equal(new Set(options).size, 5);
    assert.ok(
      options.every(
        (value) =>
          Number(value) > 0 &&
          Math.abs(Number(value) - Number(amount)) <= 5 &&
          !isRoundAmount(value),
      ),
    );
  }
  assert.deepEqual(nearbyAmounts("1001"), []);
  assert.deepEqual(nearbyAmounts("10.01"), []);
});

test("suggestions and input respect the selected gateway limits", () => {
  const limits = { minimum: "100.00", maximum: "102.00" };
  assert.deepEqual(
    nearbyAmounts("100", () => 0.5, limits),
    ["101", "102"],
  );
  assert.deepEqual(
    nearbyAmounts("200", () => 0.5, limits),
    [],
  );
  assert.equal(withinAmountLimits("100.01", limits), true);
  assert.equal(withinAmountLimits("102.01", limits), false);
  assert.equal(withinAmountLimits("1e1", limits), false);
  assert.equal(withinAmountLimits("10", null), false);
});

test("minimum selection cannot offer an amount below 100 or the higher gateway limit", () => {
  const lower = { minimum: "10", maximum: "5000" };
  assert.deepEqual(
    nearbyAmounts("100", () => 0.5, lower),
    ["101", "102", "103", "104", "105"],
  );
  assert.deepEqual(
    nearbyAmounts("90", () => 0.5, lower),
    [],
  );
  assert.equal(withinAmountLimits("99.99", lower), false);
  assert.equal(withinAmountLimits("100", lower), true);
  const higher = { minimum: "1000", maximum: "5000" };
  assert.deepEqual(
    nearbyAmounts("1000", () => 0.5, higher),
    ["1001", "1002", "1003", "1004", "1005"],
  );
  assert.equal(withinAmountLimits("999.99", higher), false);
  assert.deepEqual(
    nearbyAmounts("5000", () => 0.5, higher),
    ["4995", "4996", "4997", "4998", "4999"],
  );
});
