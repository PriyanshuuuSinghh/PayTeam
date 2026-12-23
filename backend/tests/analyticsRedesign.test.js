import assert from "node:assert/strict";
import test from "node:test";
import { getAnalyticsIntelligence } from "../src/modules/admin/analytics/intelligence.service.js";
import { reportingWindow } from "../src/modules/admin/analytics/intelligence/window.js";
import { summarizeCustomerGrowth } from "../src/modules/admin/analytics/intelligence/customerGrowth.js";
import { summarizeSettlementDays } from "../src/modules/admin/analytics/intelligence/financials.js";

const now=Date.parse("2026-12-22T06:00:00Z")/1000;
const w=reportingWindow({view:"growth",startDate:"2026-12-20",endDate:"2026-12-22"},now);
const day=Math.floor((w.start+19800)/86400);

test("registration cohorts have zero-filled days, matched prior period and nested onboarding",()=>{
  const result=summarizeCustomerGrowth([
    {day_index:day-3,registered:3},
    {day_index:day,registered:9,submitted:7,approved:5,firstPayment:2},
    {day_index:day+2,registered:2,submitted:0,approved:0,firstPayment:0}
  ],w);
  assert.deepEqual(result.days,[
    {date:"2026-12-20",current:9,previous:3},{date:"2026-12-21",current:0,previous:0},{date:"2026-12-22",current:2,previous:0}
  ]);
  assert.deepEqual(result.funnel,{registered:11,submitted:7,approved:5,firstPayment:2});
  assert.equal(result.previousRegistrations,3);
  assert.throws(()=>summarizeCustomerGrowth([{day_index:day,registered:1,submitted:2}],w));
  assert.throws(()=>summarizeCustomerGrowth([{day_index:day+3,registered:1}],w));
  assert.equal(summarizeCustomerGrowth([],w).funnel.registered,0);
});
test("settlement daily credits retain integer paise precision, zeros and reconciliation with total",()=>{
  const rows=[{posted:"9007199254741000",day_index:day,daily_amount:"9007199254740999"},{day_index:day+2,daily_amount:"1"}];
  assert.deepEqual(summarizeSettlementDays(rows,w).map(d=>d.amountPaise),["9007199254740999","0","1"]);
  assert.throws(()=>summarizeSettlementDays([{...rows[0],posted:"2"}],w));
  assert.deepEqual(summarizeSettlementDays([{posted:"0",day_index:null}],w).map(d=>d.amountPaise),["0","0","0"]);
});
test("new analytics views issue bounded parameterized read-only queries; old views remain accepted",async()=>{
  for(const [view,expected] of [["transactions",2],["growth",1],["settlements",1]]){
    const calls=[];
    const result=await getAnalyticsIntelligence({view},{now,db:{execute:async(sql,params)=>{
      calls.push({sql,params});
      assert.match(sql,/^WITH /);
      assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i);
      assert.equal((sql.match(/\?/g)||[]).length,params.length);
      return [[]];
    }}});
    assert.equal(calls.length,expected);
    assert.equal(result.view,view);
    if(view==="growth"){
      assert.match(calls[0].sql,/r.slug='US'/);
      assert.match(calls[0].sql,/LEFT JOIN kyc_cases k ON k.user_id=u.id/);
      assert.match(calls[0].sql,/SELECT DISTINCT t.user_id/);
      assert.match(calls[0].sql,/t.outcome='successful'/);
      assert.match(calls[0].sql,/p.user_id IN \(SELECT user_id FROM registered/);
      assert.equal(result.funnel.registered,0);
    }
    if(view==="settlements"){
      assert.match(calls[0].sql,/l.reason='ADD_MONEY_SETTLEMENT'/);
      assert.equal(result.daily[0].amountPaise,"0");
    }
    if(view==="transactions") assert.equal(result.paymentDetails.totals.attempts,0);
  }
  for(const view of ["overview","customers","explore","payments","financials","rewards"])
    assert.equal(reportingWindow({view},now).view,view);
});
