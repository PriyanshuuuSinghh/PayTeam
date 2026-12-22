import assert from "node:assert/strict";
import test from "node:test";
import { simulateFee, percentOf, compareCsv, validateIntelligence } from "../src/myapp/admin/components/analytics/model.js";

test("pricing simulation is integer paise and supports negative difference",()=>{
  assert.deepEqual(simulateFee("100000",150,80),{charge:1500n,cost:800n,difference:700n});
  assert.deepEqual(simulateFee("1",0,10000),{charge:0n,cost:1n,difference:-1n});
  assert.equal(simulateFee("100",1.5,80),null);
  assert.equal(simulateFee("100",10001,80),null);
  assert.equal(simulateFee("-1",100,80),null);
  assert.equal(percentOf("9007199254740999","9007199254740999"),100);
  assert.equal(percentOf(0,0),0);
});
test("export quotes unsafe spreadsheet cells and carries exact paise",()=>{
  const current={attempts:1,successfulPrincipalPaise:"9007199254740999",successRate:null};
  assert.match(compareCsv([{name:'=HYPERLINK("x")',current,previous:current}]),/"'=HYPERLINK\(""x""\)"/);
  assert.match(compareCsv([{name:"A",current,previous:current}]),/9007199254740999/);
});
test("response validation rejects incorrect views and invalid money",()=>{
  const base={view:"financials",window:{startDate:"2026-12-21",endDate:"2026-12-21",timezone:"Asia/Kolkata"},asOf:"2026-12-21T06:30:00Z",postedPrincipalPaise:"0",awaitingPrincipalPaise:"0",aged24hPrincipalPaise:"0",awaitingCount:0,reconciliationCount:0,unclassifiedCount:0,buckets:[]};
  assert.equal(validateIntelligence(base,"financials"),base);
  assert.throws(()=>validateIntelligence(base,"payments"));
  assert.throws(()=>validateIntelligence({...base,postedPrincipalPaise:0},"financials"));
});
