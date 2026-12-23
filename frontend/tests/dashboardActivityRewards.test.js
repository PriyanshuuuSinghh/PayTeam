import assert from "node:assert/strict";
import test from "node:test";
import { formatCoins,coinUnits,validRewards } from "../src/myapp/admin/components/analytics/rewardsModel.js";
import { presetRange, validateDashboardActivity } from "../src/myapp/admin/components/dashboardActivityModel.js";
import { validateIntelligence } from "../src/myapp/admin/components/analytics/model.js";

test("coin formatting is exact and does not treat coins as rupees",()=>{
  assert.equal(formatCoins("9007199254740999.000001"),"9,00,71,99,25,47,40,999.000001");
  assert.equal(coinUnits("1.000001"),1000001n);
  assert.throws(()=>coinUnits("1.12"));
});
test("inclusive presets span month boundaries",()=>{
  assert.deepEqual(presetRange("7","2026-01-03"),{startDate:"2025-12-28",endDate:"2026-01-03"});
  assert.deepEqual(presetRange("yesterday","2026-01-01"),{startDate:"2025-12-31",endDate:"2025-12-31"});
  assert.deepEqual(presetRange("30","2026-01-03"),{startDate:"2025-12-05",endDate:"2026-01-03"});
});
const window={startDate:"2026-12-21",endDate:"2026-12-21",timezone:"Asia/Kolkata"};
const reward={coins:"0.000000",customers:0,transactions:0};
const metric={attempts:0,total:0,successful:0,failed:0,reversed:0,refunded:0,cancelled:0,unresolved:0,reconciliationRequired:0,successfulPrincipalPaise:"0",volumePaise:"0",successRate:null};
test("dashboard new contract accepts no wallet, rejects inconsistent totals",()=>{
  const base={window,customers:{total:1,active:1},kyc:{pending:0,underReview:0},transactions:{...metric,failedPayments:0,currency:"INR",previousPrincipalPaise:"0",services:["Add Money","BBPS","DMT Payouts"].map(service=>({...metric,service}))},trend:[],rewards:reward};
  assert.equal(validateDashboardActivity(base).transactions.total,0);
  assert.throws(()=>validateDashboardActivity({...base,transactions:{...base.transactions,successfulPrincipalPaise:"1"}}));
  assert.throws(()=>validateDashboardActivity({...base,rewards:{...reward,coins:0}}));
});
test("rewards empty response validates and invalid penetration rejects",()=>{
  const r={...reward,previousCoins:"0.000000",penetration:{eligibleTransactions:0,rewardedTransactions:0,rate:null},repeat:{rewarded:{customers:0,repeat:0,rate:null},unrewarded:{customers:0,repeat:0,rate:null}},averageCoins:null,daily:[],services:[],schemes:[],topEarners:[]};
  assert.equal(validRewards(r),true);
  assert.equal(validateIntelligence({...r,view:"rewards",window,asOf:"2026-12-21T06:30:00Z"},"rewards").coins,"0.000000");
  assert.equal(validRewards({...r,penetration:{...r.penetration,rewardedTransactions:1}}),false);
});
