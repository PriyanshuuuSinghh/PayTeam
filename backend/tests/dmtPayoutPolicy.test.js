import assert from "node:assert/strict";
import test from "node:test";
import { configuredDmtPayoutPolicy } from "../src/modules/payments/payout/transfer/dmtPayoutPolicy.js";

test("an unavailable configured KYC document blocks both services with a configuration error", async t => {
  const { currentPayoutTerms } = await import("../src/modules/payments/payout/transfer/payoutTerms.js");
  const { createPayinRepository } = await import("../src/modules/payments/payin/payin.repository.js");
  const previous = process.env;
  process.env = { ...previous, PAYTEAM_KYC_DISCLOSURES_PATH: "missing-reviewed-terms.fixture" };
  t.after(() => { process.env = previous; });
  const unavailable = { statusCode: 503, code: "FINANCIAL_KYC_CONFIG_INVALID" };
  await assert.rejects(currentPayoutTerms({}, { userId: "2" }, configuredDmtPayoutPolicy(env, "IMPS")), unavailable);
  await assert.rejects(createPayinRepository({}).customerFor("2"), unavailable);
});

const env = {
  NIXASOFT_DMT_PAYOUT_ENABLED: "true",
  DMT_PAYOUT_ALLOWED_MODES: "IMPS,NEFT",
  DMT_PAYOUT_POLICY_REVISION: "approved-v1",
};

test("DMT payout policy requires explicit mode and revision, removes app caps, and uses published fees", () => {
  assert.equal(configuredDmtPayoutPolicy({}, "IMPS"), null);
  const policy = configuredDmtPayoutPolicy(env, "IMPS");
  assert.equal(policy.mode, "IMPS");
  assert.equal(policy.minPrincipalPaise, "1");
  assert.equal(policy.maxPrincipalPaise, "999999999999999999");
  assert.equal(policy.minTransferPaise, "0");
  assert.deepEqual(policy.windows, []);
  assert.deepEqual(
    policy.calculateFees({
      pricing: { chargePaise: "1500", instantChargePaise: "200" },
    }),
    { feePaise: "1700", taxPaise: "0", discountPaise: "0" },
  );
  assert.equal(
    policy.assessEligibility({
      beneficiary: { gateway: "PAYTEAM_LOCAL_BANK", recipientId: "1" },
    }),
    true,
  );
  assert.equal(
    policy.assessEligibility({
      beneficiary: { gateway: "OTHER", recipientId: "1" },
    }),
    false,
  );
  assert.throws(() => configuredDmtPayoutPolicy(env, "RTGS"), /mode/);
  assert.throws(
    () =>
      configuredDmtPayoutPolicy(
        { ...env, DMT_PAYOUT_POLICY_REVISION: "" },
        "IMPS",
      ),
    /revision/,
  );
});

test("legacy DMT transaction and daily settings are ignored", () => {
  const policy = configuredDmtPayoutPolicy(
    {
      ...env,
      DMT_PAYOUT_MIN_PAISE: "10000",
      DMT_PAYOUT_MAX_PAISE: "13500",
      DMT_PAYOUT_MIN_TRANSFER_PAISE: "10000",
      DMT_PAYOUT_DAILY_MAX_PAISE: "30000",
      DMT_PAYOUT_DAILY_MAX_COUNT: "3",
    },
    "IMPS",
  );
  assert.equal(policy.maxPrincipalPaise, "999999999999999999");
  assert.equal(policy.minTransferPaise, "0");
  assert.deepEqual(policy.windows, []);
});
