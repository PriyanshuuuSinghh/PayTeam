import assert from "node:assert/strict";
import test from "node:test";
import { getAnalyticsIntelligence } from "../src/modules/admin/analytics/intelligence.service.js";
import { ANALYTICS_GATEWAYS } from "../src/modules/admin/analytics/intelligence/gatewayScope.js";
import { reportingWindow } from "../src/modules/admin/analytics/intelligence/window.js";
import { summarizeActivity } from "../src/modules/admin/analytics/intelligence/overview.js";
import { summarizePayments } from "../src/modules/admin/analytics/intelligence/payments.js";

const now=Date.parse("2026-12-22T06:00:00Z")/1000;
const gateway="SILVER_PG_2";
const options={allowGateway:true};
test("only supported views accept a known exact gateway code; dashboard window stays unfiltered",()=>{
  for(const view of ["overview","transactions","settlements","payments","financials","explore"])
    for(const code of ANALYTICS_GATEWAYS)
      assert.equal(reportingWindow({view,gateway:code},now,options).gateway,code);
  for(const view of ["growth","customers","rewards"])
    assert.throws(()=>reportingWindow({view,gateway},now,options),e=>e.statusCode===400);
  for(const code of ["ALL","SILVER_PG_4","",null,[gateway], "SILVER_PG_2' OR 1=1"])
    assert.throws(()=>reportingWindow({view:"overview",gateway:code},now,options),e=>e.statusCode===400);
  assert.throws(()=>reportingWindow({gateway},now),e=>e.statusCode===400);
});
test("overview and transaction table include every PG without activity; scoped results only contain selected PG",async()=>{
  const db={execute:async()=>[[]]};
  for(const view of ["overview","transactions"]){
    const all=await getAnalyticsIntelligence({view},{now,db});
    assert.deepEqual(all.paymentDetails.gateways.map(g=>g.name),ANALYTICS_GATEWAYS);
    assert.ok(all.paymentDetails.gateways.every(g=>g.attempts===0&&g.successRate===null&&g.medianSeconds===null));
    assert.deepEqual(all.gateways.map(g=>g.name),ANALYTICS_GATEWAYS);
    const selected=await getAnalyticsIntelligence({view,gateway},{now,db});
    assert.equal(selected.gateway,gateway);
    assert.deepEqual(selected.paymentDetails.gateways.map(g=>g.name),[gateway]);
    assert.deepEqual(selected.gateways.map(g=>g.name),[gateway]);
    assert.deepEqual(selected.services.map(s=>s.name),["Add Money"]);
  }
});
test("gateway parameter reaches both current/prior activity and settlement posting/backlog statements",async()=>{
  for(const view of ["overview","transactions","settlements"]){
    const calls=[];
    await getAnalyticsIntelligence({view,gateway},{now,db:{execute:async(sql,params)=>{
      calls.push({sql,params});
      assert.equal((sql.match(/\?/g)||[]).length,params.length);
      assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i);
      assert.ok(params.includes(gateway));
      assert.ok(sql.includes("p.gateway_code = ?"));
      assert.ok(!sql.includes(gateway));
      return [[]];
    }}});
    if(view==="settlements"){
      assert.equal(calls.length,1);
      assert.equal((calls[0].sql.match(/p\.gateway_code = \?/g)||[]).length,2);
      assert.deepEqual(calls[0].params.filter(p=>p===gateway),[gateway,gateway]);
    }else{
      assert.equal(calls.length,2);
      const trend=calls.find(c=>c.sql.includes("WITH cohort"));
      assert.equal(trend.params.length,5);
      assert.doesNotMatch(trend.sql,/bbps_orders|FROM payouts/);
      assert.equal(trend.params.at(-1),gateway);
    }
  }
});
test("aggregation rejects mixed-scope rows rather than accidentally returning another PG",()=>{
  const w=reportingWindow({view:"overview",gateway},now,options);
  const row={service:"Add Money",gateway,outcome:"successful",attempts:2,principal:"27000",flagged:0,hour_index:(w.start+19800)/3600};
  const result=summarizeActivity([row],w);
  assert.equal(result.totals.current.successfulPrincipalPaise,"27000");
  assert.equal(result.gateways[0].current.attempts,2);
  assert.throws(()=>summarizeActivity([{...row,gateway:"SILVER_PG_5"}],w));
  assert.throws(()=>summarizePayments([{gateway:"SILVER_PG_5"}],gateway));
});
