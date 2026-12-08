import assert from "node:assert/strict";
import test from "node:test";
import { configuredDmtPayoutPolicy } from "./dmtPayoutPolicy.js";

const env = { NIXASOFT_DMT_PAYOUT_ENABLED: "true", DMT_PAYOUT_ALLOWED_MODES: "IMPS,NEFT",
  DMT_PAYOUT_MIN_PAISE: "10000", DMT_PAYOUT_MAX_PAISE: "1000000",
  DMT_PAYOUT_DAILY_MAX_PAISE: "2000000", DMT_PAYOUT_DAILY_MAX_COUNT: "3",
  DMT_PAYOUT_POLICY_REVISION: "approved-v1" };

test("payout policy requires explicit mode and limits and uses the published slab as the full fee", () => {
  assert.equal(configuredDmtPayoutPolicy({}, "IMPS"), null);
  const policy = configuredDmtPayoutPolicy(env, "IMPS");
  assert.equal(policy.mode, "IMPS");
  assert.equal(policy.maxPrincipalPaise, "1000000");
  assert.deepEqual(policy.calculateFees({ pricing: { chargePaise: "1500", instantChargePaise: "200" } }),
    { feePaise: "1700", taxPaise: "0", discountPaise: "0" });
  assert.equal(policy.assessEligibility({ beneficiary: { gateway: "PAYTEAM_LOCAL_BANK", recipientId: "1" } }), true);
  assert.equal(policy.assessEligibility({ beneficiary: { gateway: "OTHER", recipientId: "1" } }), false);
  assert.throws(() => configuredDmtPayoutPolicy(env, "RTGS"), /mode/);
  assert.throws(() => configuredDmtPayoutPolicy({ ...env, DMT_PAYOUT_DAILY_MAX_PAISE: "0" }, "IMPS"), /positive/);
  assert.throws(() => configuredDmtPayoutPolicy({ ...env, DMT_PAYOUT_DAILY_MAX_PAISE: "10" }, "IMPS"), /invalid/);
});
