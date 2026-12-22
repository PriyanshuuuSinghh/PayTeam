import assert from "node:assert/strict";
import test from "node:test";
import { analyticsGateways } from "../src/myapp/admin/components/analytics/gatewayScope.js";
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

test("redesigned analytics maps old URLs to the five current tabs and validates new metrics", async()=>{
  const {analyticsView,tabs}=await import("../src/myapp/admin/components/analytics/model.js");
  assert.deepEqual(tabs,["overview","transactions","growth","settlements","rewards"]);
  assert.equal(analyticsView("overview"),"overview");
  for(const view of ["payments","explore"]) assert.equal(analyticsView(view),"transactions");
  assert.equal(analyticsView("customers"),"growth");
  assert.equal(analyticsView("financials"),"settlements");
  assert.equal(analyticsView("__proto__"),"overview");
  const common={window:{startDate:"2026-12-22",endDate:"2026-12-22",timezone:"Asia/Kolkata"},asOf:"2026-12-22T06:00:00Z"};
  const growth={...common,view:"growth",funnel:{registered:5,submitted:4,approved:3,firstPayment:2},previousRegistrations:2,days:[{date:"2026-12-22",current:5,previous:2}]};
  assert.equal(validateIntelligence(growth,"growth"),growth);
  assert.throws(()=>validateIntelligence({...growth,funnel:{...growth.funnel,approved:5}},"growth"));
  assert.throws(()=>validateIntelligence({...growth,previousRegistrations:3},"growth"));
  const settlement={...common,view:"settlements",postedPrincipalPaise:"9007199254740999",awaitingPrincipalPaise:"0",aged24hPrincipalPaise:"0",awaitingCount:0,reconciliationCount:0,unclassifiedCount:0,buckets:[],daily:[{date:"2026-12-22",amountPaise:"9007199254740999"}]};
  assert.equal(validateIntelligence(settlement,"settlements"),settlement);
  assert.throws(()=>validateIntelligence({...settlement,postedPrincipalPaise:"1"},"settlements"));
});


test("transactions requires both activity and payment detail payloads",()=>{
  const base={view:"transactions",window:{startDate:"2026-12-22",endDate:"2026-12-22",timezone:"Asia/Kolkata"},asOf:"2026-12-22T06:00:00Z"};
  const metric={attempts:0,successful:0,failed:0,refunded:0,reversed:0,cancelled:0,unresolved:0,reconciliationRequired:0,successfulPrincipalPaise:"0",successRate:null};
  const paymentDetails={totals:{attempts:0,successful:0,failed:0,reversed:0,unresolved:0,flagged:0},successRate:null,funnel:[],failures:[],gateways:analyticsGateways.map(name=>({name,attempts:0,successful:0,failed:0,reversed:0,unresolved:0,flagged:0,latencyCount:0,medianSeconds:null,successfulPrincipalPaise:"0",successRate:null}))};
  const payload={...base,totals:{current:metric,previous:metric},services:[],gateways:analyticsGateways.map(name=>({name,current:metric,previous:metric})),trend:{unit:"hour",buckets:[]},heatmap:Array.from({length:7},()=>Array(24).fill(null)),insights:[],paymentDetails};
  assert.equal(validateIntelligence(payload,"transactions"),payload);
  assert.throws(()=>validateIntelligence({...payload,paymentDetails:null},"transactions"));
});
