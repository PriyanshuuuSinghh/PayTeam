import assert from "node:assert/strict";
import { test } from "node:test";
import { requireTestOwner, requireTestAmount, validateHostedSelection, initiationTestConfigured, storedHostedCalculation, HOSTED_POLICY } from "./pg5CheckoutPolicy.js";
const env = { APP_ENV:"development", NODE_ENV:"development", PAYTEAM_PG5_INITIATION_TEST_ENABLED:"true", PAYTEAM_SILVER_PG5_ROUTES_ENABLED:"true", PAYTEAM_PG5_INITIATION_TEST_USER_ID:"52" };
test("live initiation is development-only and bound to exactly one customer", () => {
  assert.equal(initiationTestConfigured(env),true);
  requireTestOwner("52",env);
  assert.throws(()=>requireTestOwner("53",env),{code:"PG5_TEST_ONLY"});
  assert.throws(()=>requireTestOwner("52",{...env,NODE_ENV:"production"}),{code:"PG5_TEST_ONLY"});
  assert.throws(()=>requireTestOwner("52",{...env,PAYTEAM_PG5_INITIATION_TEST_ENABLED:"false"}),{code:"PG5_TEST_ONLY"});
});
test("chosen amount and settlement type are validated, with no silent amount change",()=>{
  assert.throws(()=>validateHostedSelection("1000.00","INSTANT"),{code:"PG5_NON_ROUND_AMOUNT_REQUIRED"});
  assert.throws(()=>validateHostedSelection("1001.00","unknown"),{code:"SETTLEMENT_TYPE_REQUIRED"});
  assert.equal(validateHostedSelection("1001.00","T_PLUS_1"),100100n);
  requireTestAmount(validateHostedSelection("11.00","INSTANT"));
  assert.throws(()=>requireTestAmount(2001n),{code:"PG5_TEST_AMOUNT_LIMIT"});
});
test("hold policy is taken from persisted snapshot, not a mutable environment flag",()=>{
  const snapshot={policy:HOSTED_POLICY,settlementType:"T_PLUS_1"};
  assert.deepEqual(storedHostedCalculation({calculation_snapshot:JSON.stringify(snapshot)}),snapshot);
  assert.equal(storedHostedCalculation({calculation_snapshot:{operator:{code:"PG5_CHECKOUT"}}}),null);
});
