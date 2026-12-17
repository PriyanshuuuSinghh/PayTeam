import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calculatePricing,
  calculateWalletLoadPricing,
} from "../src/modules/scheme-management/pricingEngine.js";
import { parsePricing, parseActivePricing } from "../src/modules/scheme-management/schemePricing.validator.js";

const disabled = { type: "disabled" };
const price = (
  amount,
  charge,
  cashback = disabled,
  commission = disabled,
  instantCharge = null,
  coinsMultiplier = "0",
) =>
  calculatePricing(
    amount,
    parsePricing({
      charge,
      cashback,
      commission,
      instantCharge,
      coinsMultiplier,
    }),
  );

test("pricing uses exact bigint arithmetic and rounds fractional paise half up", () => {
  const charge = { type: "percentage", value: "12.5000" };
  assert.equal(price(3n, charge).chargePaise, "0");
  assert.equal(price(4n, charge).chargePaise, "1");
  assert.equal(price(12n, charge).chargePaise, "2");
  assert.deepEqual(
    price(
      999_999_999_999n,
      { type: "percentage", value: "100" },
      { type: "flat", value: "0.01" },
    ),
    {
      currency: "INR",
      rounding: "HALF_UP_TO_PAISE",
      amountPaise: "999999999999",
      chargePaise: "999999999999",
      coinsMultiplier: "0.0000",
      coinsEarned: "0.000000",
      commissionPaise: "0",
      instantChargePaise: "0",
      cashbackPaise: "1",
      payablePaise: "1999999999998",
    },
  );
});

test("historical commission is ignored; configured instant charge is computed separately", () => {
  const result = price(
    200_000n,
    { type: "flat", value: "3.00" },
    disabled,
    { type: "percentage", value: "2" },
    { type: "flat", value: "1.25" },
  );
  assert.equal(result.commissionPaise, "0");
  assert.equal(result.instantChargePaise, "125");
  assert.equal(result.chargePaise, "300");
  assert.equal(result.payablePaise, "200300");
  assert.equal(
    price(200_000n, disabled, disabled, { type: "flat", value: "10" })
      .commissionPaise,
    "0",
  );
  assert.equal(
    price(200_000n, disabled, disabled, disabled).commissionPaise,
    "0",
  );
});

test("each charge category calculates independently and No Charge contributes zero", () => {
  const result = price(
    200_000n,
    { type: "percentage", value: "1.5" },
    disabled,
    { type: "flat", value: "10" },
    { type: "percentage", value: "0.25" },
  );
  assert.equal(result.chargePaise, "3000");
  assert.equal(result.commissionPaise, "0");
  assert.equal(result.instantChargePaise, "500");
  assert.equal(result.payablePaise, "203000");

  const noCharge = price(200_000n, disabled, disabled, disabled, null);
  assert.equal(noCharge.chargePaise, "0");
  assert.equal(noCharge.commissionPaise, "0");
  assert.equal(noCharge.instantChargePaise, "0");
  assert.equal(noCharge.payablePaise, "200000");
});

test("slab upper boundaries are inclusive and min/max clamp each rounded rule independently", () => {
  const charge = {
    type: "slab",
    minimum: "1",
    maximum: "7",
    slabs: [
      { upTo: "100.00", type: "flat", value: "0.25" },
      { upTo: "200.00", type: "percentage", value: "20" },
      { upTo: null, type: "flat", value: "6.50" },
    ],
  };
  const cashback = { type: "percentage", value: "5", maximum: "2" };
  assert.equal(price(10_000n, charge, cashback).chargePaise, "100");
  assert.equal(price(10_001n, charge, cashback).chargePaise, "700");
  assert.equal(price(20_000n, charge, cashback).chargePaise, "700");
  const above = price(20_001n, charge, cashback);
  assert.equal(above.chargePaise, "650");
  assert.equal(above.cashbackPaise, "200");
  assert.equal(above.payablePaise, "20651");
  assert.equal(
    price(100n, { type: "flat", value: "2", maximum: "0" }).chargePaise,
    "0",
  );
  assert.throws(() => price(100n, { ...charge, minimum: "8" }), {
    statusCode: 400,
  });
  assert.throws(() => price(100n, { ...disabled, maximum: "1" }), {
    statusCode: 400,
  });
});

test("Coins use exact decimal multiplication of the payment amount by the configured operator multiplier", () => {
  const charge = { type: "disabled" };
  const earn = (paise, coinsMultiplier) =>
    price(paise, charge, disabled, disabled, null, coinsMultiplier).coinsEarned;
  assert.equal(earn(100_000n, "1"), "1000.000000");
  assert.equal(earn(100_000n, "0.5"), "500.000000");
  assert.equal(earn(200_000n, "0.5"), "1000.000000");
  assert.equal(earn(100_000n, "1.25"), "1250.000000");
  assert.equal(earn(100_000n, "0"), "0.000000");
});

test("wallet loading uses gross-inclusive fees and only applies instant fees for INSTANT", () => {
  const config = parseActivePricing({
    charge: { type: "percentage", value: "2" },
    cashback: disabled,
    instantCharge: { type: "percentage", value: "0.5" },
    coinsMultiplier: "0.5",
  });
  const delayed = calculateWalletLoadPricing(100000n, config, "T_PLUS_1");
  const instant = calculateWalletLoadPricing(100000n, config, "INSTANT");
  assert.equal(delayed.payablePaise, "100000");
  assert.equal(delayed.serviceChargePaise, "2000");
  assert.equal(delayed.instantChargePaise, "0");
  assert.equal(delayed.walletCreditPaise, "98000");
  assert.equal(instant.instantChargePaise, "500");
  assert.equal(instant.totalChargePaise, "2500");
  assert.equal(instant.walletCreditPaise, "97500");
  assert.equal(instant.coinsEarned, "500.000000");
  assert.equal(delayed.coinsEarned, instant.coinsEarned);
  assert.equal(Object.hasOwn(instant, "commissionPaise"), false);
  assert.throws(() => calculateWalletLoadPricing(100000n, config), {
    statusCode: 400,
  });
});

test("flat instant charges, disabled charges, historical commission and invalid credit", () => {
  const config = parsePricing({
    charge: disabled,
    cashback: disabled,
    commission: { type: "flat", value: "3" },
    instantCharge: { type: "flat", value: "5" },
    coinsMultiplier: "1",
  });
  assert.equal(
    calculateWalletLoadPricing(10000n, config, "INSTANT").walletCreditPaise,
    "9500",
  );
  assert.equal(
    calculateWalletLoadPricing(10000n, config, "T_PLUS_1").walletCreditPaise,
    "10000",
  );
  assert.throws(() => calculateWalletLoadPricing(500n, config, "INSTANT"), {
    statusCode: 409,
  });
  assert.throws(
    () =>
      parseActivePricing({
        charge: disabled,
        cashback: disabled,
        commission: { type: "flat", value: "3" },
      }),
    { code: "COMMISSION_UNSUPPORTED" },
  );
});
