import test from "node:test";
import assert from "node:assert/strict";
import { sampleAnalytics, sampleDashboard } from "../src/myapp/admin/components/analytics/sampleData.js";
import { validateIntelligence } from "../src/myapp/admin/components/analytics/model.js";
import { validateDashboardActivity } from "../src/myapp/admin/components/dashboardActivityModel.js";
import { hourlyRows, chartScale } from "../src/myapp/admin/components/analytics/chartSeries.js";

test("all sample views validate against the real read models and agree on shared totals",()=>{
  for(const range of [
    {startDate:"2026-12-22",endDate:"2026-12-22"},
    {startDate:"2026-12-16",endDate:"2026-12-22"},
    {startDate:"2026-12-01",endDate:"2026-12-31"},
  ]){
    const d=validateDashboardActivity(sampleDashboard(range));
    const o=validateIntelligence(sampleAnalytics("overview",range),"overview");
    const t=validateIntelligence(sampleAnalytics("transactions",range),"transactions");
    const r=validateIntelligence(sampleAnalytics("rewards",range),"rewards");
    validateIntelligence(sampleAnalytics("growth",range),"growth");
    validateIntelligence(sampleAnalytics("settlements",range),"settlements");
    assert.equal(d.transactions.successfulPrincipalPaise,o.totals.current.successfulPrincipalPaise);
    assert.equal(d.transactions.total,o.totals.current.attempts);
    assert.deepEqual(t.totals,o.totals);
    assert.equal(d.rewards.coins,r.coins);
    assert.ok(d.transactions.successful>0);
    assert.equal(o.trend.buckets.reduce((n,b)=>n+b.current.attempts,0),d.transactions.total);
    assert.equal(o.trend.buckets.reduce((n,b)=>n+BigInt(b.current.successfulPrincipalPaise),0n).toString(),d.transactions.successfulPrincipalPaise);
    assert.equal(t.paymentDetails.funnel.every((step,i)=>!i||step.count<=t.paymentDetails.funnel[i-1].count),true);
    assert.ok(r.penetration.rewardedTransactions<=r.penetration.eligibleTransactions);
    assert.deepEqual(sampleDashboard(range),sampleDashboard(range));
  }
});
test("today's hourly chart displays all 24 slots but future hours are missing, not zeros",()=>{
  const buckets=Array.from({length:11},(_,i)=>({current:{attempts:i},previous:{attempts:i+2}}));
  const rows=hourlyRows(buckets,"attempts");
  assert.equal(rows.length,24);
  assert.deepEqual(rows[0],{label:"00:00",current:0,previous:2});
  assert.deepEqual(rows[10],{label:"10:00",current:10,previous:12});
  assert.deepEqual(rows[11],{label:"11:00",current:null,previous:null});
  assert.deepEqual(rows[23],{label:"23:00",current:null,previous:null});
  assert.equal(hourlyRows([],"attempts").every(r=>r.current===null),true);
  const sample=sampleAnalytics("overview",{startDate:"2026-12-22",endDate:"2026-12-22"});
  assert.equal(hourlyRows(sample.trend.buckets,"attempts").every(r=>r.current!==null),true);
});
test("axis scale rounds up, preserves exact large amounts, and ignores missing points",()=>{
  assert.deepEqual(chartScale([{current:0,previous:null},{current:null,previous:null}],true),{maximum:0n,step:0n});
  assert.deepEqual(chartScale([{current:"100",previous:"234"}],true),{maximum:250n,step:50n});
  assert.ok(chartScale([{current:"9007199254740999",previous:null}],false).maximum>=9007199254740999n);
});

test("sample PG filters partition Add Money and settlement metrics exactly, without changing other views",async()=>{
  const { analyticsGateways, selectedGateway }=await import("../src/myapp/admin/components/analytics/gatewayScope.js");
  const range={startDate:"2026-12-16",endDate:"2026-12-22"};
  const all=validateIntelligence(sampleAnalytics("overview",range),"overview");
  const settlements=sampleAnalytics("settlements",range);
  assert.deepEqual(all.paymentDetails.gateways.map(g=>g.name),analyticsGateways);
  const scoped=analyticsGateways.map(code=>{
    const overview=validateIntelligence(sampleAnalytics("overview",range,code),"overview",code);
    const t=validateIntelligence(sampleAnalytics("transactions",range,code),"transactions",code);
    const s=validateIntelligence(sampleAnalytics("settlements",range,code),"settlements",code);
    assert.deepEqual(overview.services.map(r=>r.name),["Add Money"]);
    assert.deepEqual(overview.paymentDetails.gateways.map(g=>g.name),[code]);
    assert.deepEqual(overview.totals,t.totals);
    assert.equal(overview.totals.current.attempts,all.gateways.find(g=>g.name===code).current.attempts);
    assert.throws(()=>validateIntelligence(all,"overview",code));
    return {overview,s};
  });
  const addMoney=all.services[0].current;
  assert.equal(scoped.reduce((n,r)=>n+r.overview.totals.current.attempts,0),addMoney.attempts);
  assert.equal(scoped.reduce((n,r)=>n+BigInt(r.overview.totals.current.successfulPrincipalPaise),0n).toString(),addMoney.successfulPrincipalPaise);
  assert.equal(scoped.reduce((n,r)=>n+BigInt(r.s.postedPrincipalPaise),0n).toString(),settlements.postedPrincipalPaise);
  assert.equal(scoped.reduce((n,r)=>n+BigInt(r.s.awaitingPrincipalPaise),0n).toString(),settlements.awaitingPrincipalPaise);
  for(const view of ["growth","rewards"]){
    assert.equal(selectedGateway(view,analyticsGateways[0]),null);
    assert.deepEqual(sampleAnalytics(view,range,analyticsGateways[0]),sampleAnalytics(view,range));
  }
});

test("inconsistent rates, bucket totals and cross-query gateway data fail closed", () => {
  const range={startDate:"2026-12-21",endDate:"2026-12-21"};
  const make=()=>sampleAnalytics("overview",range);
  const data=make();
  delete data.paymentDetails.funnel;
  delete data.paymentDetails.failures;
  data.paymentDetails.gatewayTableOnly=true;
  assert.equal(validateIntelligence(data,"overview"),data);
  for(const mutate of [
    d=>d.totals.current.successRate=999,
    d=>d.trend.buckets[0].current.successfulPrincipalPaise="999999",
    d=>d.paymentDetails.gateways[0].successfulPrincipalPaise="999999",
  ]) { const invalid=make();mutate(invalid);assert.throws(()=>validateIntelligence(invalid,"overview")); }
  const dashboard=sampleDashboard(range);
  dashboard.transactions.successRate=99.999;
  assert.throws(()=>validateDashboardActivity(dashboard));
});
