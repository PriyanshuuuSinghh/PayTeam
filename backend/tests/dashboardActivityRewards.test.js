import assert from "node:assert/strict";
import test from "node:test";
import { reportingWindow, DAY } from "../src/modules/admin/analytics/intelligence/window.js";
import { getDashboardActivity, summarizeDashboardActivity } from "../src/modules/admin/dashboard/dashboardActivity.service.js";
import { readRewards, summarizeRewards } from "../src/modules/admin/analytics/intelligence/rewards.js";

const now=Date.parse("2026-12-21T06:30:00Z")/1000;
const w=reportingWindow({},now);
const meta={total:8000,active:7900,pending:2,under_review:1};
const day=(w.start+19800)/DAY;
function row(service,outcome,attempts,principal,attempted,prior="0",index=day,flagged=0) {
  return {...meta,service,outcome,attempts,principal,attempted,prior_principal:prior,day_index:index,flagged};
}
test("selected totals are distinct from prior and seven-day historical chart; no wallet balances",()=>{
  const d=summarizeDashboardActivity([
    row("Add Money","successful",2,"9007199254740999","9007199254741000"),
    row("BBPS","refunded",1,"0","1000"),
    row("DMT Payouts","cancelled",1,"0","100"),
    row("DMT Payouts","unresolved",1,"0","100", "0",day,1),
    row("BBPS","successful",1,"200","210","100",day-1),
  ],w,w.start-6*DAY);
  assert.equal(d.transactions.successfulPrincipalPaise,"9007199254740999");
  assert.equal(d.transactions.total,5);
  assert.equal(d.transactions.successRate,66.67);
  assert.equal(d.transactions.previousPrincipalPaise,"100");
  assert.equal(d.trend.length,7);
  assert.equal(d.trend[5].successfulPrincipalPaise,"200");
  assert.equal(d.trend[6].attempts,5);
  assert.equal("wallet" in d,false);
  assert.equal(d.customers.total,8000);
});
test("empty transactions preserve current customer and KYC metadata",()=>{
  const d=summarizeDashboardActivity([{...meta,service:null}],w,w.start-6*DAY);
  assert.equal(d.transactions.successRate,null);
  assert.equal(d.transactions.successfulPrincipalPaise,"0");
  assert.equal(d.trend.every(x=>x.attempts===0),true);
  assert.equal(d.kyc.pending,2);
});
test("coin totals preserve six-decimal precision, distinct totals and empty dates",()=>{
  const r=summarizeRewards([
    {kind:"total",coins:"9007199254740999.000001",customers:1,transactions:2},
    {kind:"prior",coins:"1.000000",customers:1,transactions:1},
    {kind:"penetration",customers:2,transactions:4},
    {kind:"repeat_rewarded",customers:1,transactions:1},
    {kind:"repeat_unrewarded",customers:2,transactions:0},
  ],w);
  assert.equal(r.coins,"9007199254740999.000001");
  assert.equal(r.averageCoins,"4503599627370499.500001");
  assert.equal(r.previousCoins,"1.000000");
  assert.equal(r.penetration.rate,50);
  assert.equal(r.repeat.rewarded.rate,100);
  assert.equal(r.repeat.unrewarded.rate,0);
  assert.equal(r.daily[0].coins,"0.000000");
});
test("dashboard two bounded read-only statements and rewards one; filters rejected before SQL",async()=>{
  const queries=[];
  const db={execute:async(sql,params)=>{
    queries.push(sql);
    assert.equal((sql.match(/\?/g)||[]).length,params.length);
    assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|ALTER|DROP)\b/i);
    return sql.startsWith("WITH credits")?[[{kind:"total",coins:"0",customers:0,transactions:0}]]:[[{...meta,service:null}]];
  }};
  const d=await getDashboardActivity({}, {db,now});
  assert.equal(d.rewards.coins,"0.000000");
  assert.equal(queries.length,2);
  assert.match(queries[0],/PAYOUT_DEBIT/);
  assert.doesNotMatch(queries[0],/user_wallets/);
  assert.match(queries[1],/coin_ledger_entries/);
  assert.match(queries[1],/c.entry_type='CREDIT'/);
  const r=await readRewards(db,w);
  assert.equal(r.penetration.rate,null);
  assert.equal(queries.length,3);
  assert.match(queries[2],/COUNT\(DISTINCT service,source_id\)/);
  await assert.rejects(()=>getDashboardActivity({startDate:"2026-01-01",endDate:"2026-12-21"},{db,now}));
  assert.equal(queries.length,3);
});
