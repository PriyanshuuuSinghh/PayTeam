import assert from "node:assert/strict";
import test from "node:test";
import { getAnalyticsIntelligence } from "../src/modules/admin/analytics/intelligence.service.js";
import { reportingWindow } from "../src/modules/admin/analytics/intelligence/window.js";
import { summarizeActivity } from "../src/modules/admin/analytics/intelligence/overview.js";
import { summarizePayments } from "../src/modules/admin/analytics/intelligence/payments.js";
import { summarizeCustomers } from "../src/modules/admin/analytics/intelligence/customers.js";
import { summarizeFinancials } from "../src/modules/admin/analytics/intelligence/financials.js";
import { fundedDmt, transactionCohort, bounds } from "../src/modules/admin/analytics/intelligence/cohort.js";

const now = Date.parse("2026-12-21T06:30:00Z")/1000;
const w = reportingWindow({}, now);
test("today and previous period use identical elapsed IST windows", () => {
  assert.equal(w.startDate, "2026-12-21");
  assert.equal(w.cutoff-w.start, 43200);
  assert.equal(w.previousCutoff-w.previousStart, 43200);
  assert.equal(w.start-w.previousStart, 86400);
  for (const query of [{view:"bad"}, {view:["overview"]}, {startDate:"2026-12-21"}, {startDate:"2026-10-01",endDate:"2026-12-21"}, {operator:"x"}])
    assert.throws(()=>reportingWindow(query,now), e=>e.statusCode===400);
});
test("outcomes partition, flags exclude success, cancellation excludes denominator, exact principal", () => {
  const hour_index=(w.start+19800)/3600;
  const row=(service,outcome,attempts,principal="0",flagged=0)=>({service,outcome,attempts,principal,flagged,hour_index});
  const data=summarizeActivity([
    row("Add Money","successful",2,"9007199254740999"),
    row("Add Money","unresolved",1,"0",1),
    row("Add Money","reversed",1),
    row("BBPS","failed",1),row("BBPS","refunded",1),
    row("DMT Payouts","cancelled",1),row("DMT Payouts","successful",1,"1"),
    {...row("BBPS","successful",1,"10"),hour_index:hour_index-24}
  ],w);
  const t=data.totals.current;
  assert.equal(t.attempts,8);
  assert.equal(t.successRate,50);
  assert.equal(t.successfulPrincipalPaise,"9007199254741000");
  assert.equal(t.reconciliationRequired,1);
  assert.equal(data.totals.previous.attempts,1);
  assert.equal(data.heatmap[0][0],8);
  assert.equal(data.heatmap[0][12],null);
  assert.equal(data.trend.buckets.length,12);
  assert.equal(data.trend.buckets[0].previous.successful,1);
  assert.throws(()=>summarizeActivity([row("BBPS","successful",1,"1",1)],w));
});
test("funnel is nested, failures partition, inactive gateways have unknown not zero rate", () => {
  const row={gateway:"SILVER_PG_5",attempts:5,successful:1,failed:2,reversed:1,unresolved:1,flagged:1,ordered:4,verified:2,credited:1,initiationRejected:1,providerFailed:0,otherFailed:1,latencyCount:2,medianSeconds:"1.25",principal:"100"};
  const p=summarizePayments([row]);
  assert.deepEqual(p.funnel.map(x=>x.count),[5,4,2,1]);
  assert.equal(p.successRate,25);
  assert.equal(p.gateways.length,5);
  assert.equal(p.gateways.find(g=>g.name==="SILVER_PG_1").successRate,null);
  assert.equal(p.gateways.find(g=>g.name==="SILVER_PG_5").medianSeconds,1.25);
  assert.throws(()=>summarizePayments([{...row,credited:3}]));
  assert.throws(()=>summarizePayments([{...row,otherFailed:0}]));
});
test("customer cohorts distinguish future weeks, first-time, and partial weeks", () => {
  const c=summarizeCustomers([{first_week:100,customers:5,active_count:4,first_count:3,multi_count:1,w0:5,w1:0}],100);
  assert.equal(c.returning,1);
  assert.equal(c.returningShare,25);
  assert.deepEqual(c.cohorts[4].weeks,[{count:5,rate:100,partial:true},null,null,null,null]);
  assert.equal(summarizeCustomers([],100).returningShare,null);
});
test("ageing uses exact arithmetic and flags stay separate", () => {
  const f=summarizeFinancials({posted:"200",n0:1,v0:"200",n2:2,v2:"9007199254740999",n3:1,v3:"1",flagged:2,unclassified:3});
  assert.equal(f.awaitingPrincipalPaise,"9007199254741200");
  assert.equal(f.aged24hPrincipalPaise,"9007199254741000");
  assert.equal(f.awaitingCount,4);
  assert.equal(f.reconciliationCount,2);
  assert.equal(f.contributionAvailable,false);
});
test("each view runs bounded parameterized reads, no execution/provider operations, empty metrics valid",async()=>{
  for(const view of ["overview","payments","customers","financials","explore"]){
    let calls=0;
    const data=await getAnalyticsIntelligence({view},{now,db:{execute:async(sql,params)=>{
      calls++;
      assert.match(sql,/^WITH /);
      assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i);
      assert.equal((sql.match(/\?/g)||[]).length,params.length);
      assert.ok(params.every(p=>typeof p==="string"));
      return [[]];
    }}});
    assert.equal(calls,view==="overview"?2:1);
    assert.equal(data.view,view);
    assert.equal(data.window.timezone,"Asia/Kolkata");
  }
  assert.match(transactionCohort(bounds),/PG5_ORDER_CREATED/);
  assert.match(fundedDmt,/le.user_id = p.user_id/);
  assert.match(fundedDmt,/PAYOUT_DEBIT/);
});
