import assert from "node:assert/strict";
import test from "node:test";
import { dmtNetAmount, payoutQuoteFingerprint } from "../src/modules/payments/payout/transfer/payoutTerms.js";

test("DMT transfers the entered amount after published fees without increasing the wallet debit", () => {
  for (const [gross, slab, instant, net] of [
    [50000n, 1500n, 0n, 48500n],
    [10000n, 1500n, 100n, 8400n],
    [1501n, 1500n, 0n, 1n],
  ]) {
    assert.equal(dmtNetAmount(gross, slab + instant), net);
    assert.equal(net + slab + instant, gross);
  }
  for (const gross of [1499n, 1500n]) {
    assert.throws(() => dmtNetAmount(gross, 1500n), {
      code: "PAYOUT_AMOUNT_BELOW_CHARGES",
    });
  }
});

test("a quote fingerprint binds the entered debit and provider transfer independently", () => {
  const id = "00000000-0000-4000-a000-000000000001";
  const terms = {
    enteredAmountPaise: "50000",
    principalPaise: "48500",
    feePaise: "1500",
    totalDebitPaise: "50000",
  };
  const digest = payoutQuoteFingerprint(id, terms);
  assert.notEqual(
    digest,
    payoutQuoteFingerprint(id, { ...terms, principalPaise: "50000" }),
  );
  assert.notEqual(
    digest,
    payoutQuoteFingerprint(id, { ...terms, enteredAmountPaise: "51500" }),
  );
});

test("the configured provider minimum applies to the bank transfer after fees", () => {
  assert.throws(() => dmtNetAmount(10000n, 1500n, 10000n), {
    code: "DMT_TRANSFER_BELOW_MINIMUM",
    errors: [
      {
        transferAmountPaise: "8500",
        minimumTransferPaise: "10000",
        minimumEnteredPaise: "11500",
      },
    ],
  });
  assert.throws(() => dmtNetAmount(11499n, 1500n, 10000n), {
    code: "DMT_TRANSFER_BELOW_MINIMUM",
  });
  assert.equal(dmtNetAmount(11500n, 1500n, 10000n), 10000n);
  assert.equal(dmtNetAmount(13500n, 1500n, 10000n), 12000n);
});
