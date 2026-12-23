import test from "node:test";
import assert from "node:assert/strict";
import { createCustomerReportsReader, createAdminReportsReader, parseReportQuery, REPORT_EXPORT_LIMIT } from "../src/modules/payments/reports/customerReports.js";
const query = { from:"2026-12-01",to:"2026-12-10" };
const userId = "42";
const gatewayCodes = ["SILVER_PG_1","SILVER_PG_5"];
const summary = {total:"2",successful:"1",pending:"1",failed:"0",totalPaise:"200001"};
const pg = {kind:"pg",id:"9",requestId:"PG1-TEST",gateway:"SILVER_PG_1",providerReference:"provider-123",bankReference:null,paymentMethod:"UPI",service:"Add Money",amountPaise:"100000",rawStatus:"SUCCESS",status:"SUCCESS",needsReconciliation:0,createdAt:"2026-12-10T05:00:00.000000Z",walletDelta:"96.53"};
function fixture(records=[{...summary,...pg}],allowed=true) {
  const calls=[];
  const db={async execute(sql,args){calls.push({sql,args});return [calls.length===1 ? (allowed?[{id:42}]:[]) : records];}};
  return {calls,reader:createCustomerReportsReader({db,gatewayCodes})};
}
test("IST day range is inclusive at both endpoints and uses exclusive UTC end",()=>{
  const f=parseReportQuery("all",query);
  assert.equal(f.from,"2026-11-30 18:30:00");assert.equal(f.to,"2026-12-10 18:30:00");
});
test("rejects invalid dates, ranges, injection-like filter keys and owner overrides",()=>{
  for (const q of [{...query,from:"2026-02-30"},{...query,to:"2026-11-01"},{...query,from:"2024-01-01"},{...query,userId:"43"},{...query,pageSize:"5000"},{...query,page:"-1"},{...query,status:"' OR 1=1"},{...query,q:["a"]},{...query,export:"true"}]) assert.throws(()=>parseReportQuery("all",q),{statusCode:400});
  assert.throws(()=>parseReportQuery("pg",{...query,kind:"payout"}),{statusCode:400});
});
test("blocks noncustomers and unapproved users before reading records",async()=>{
  const {reader,calls}=fixture([],false);await assert.rejects(reader({userId,report:"all",query}),{statusCode:403});
  assert.equal(calls.length,1); assert.match(calls[0].sql,/r.slug='US'/);assert.match(calls[0].sql,/k.status='approved'/);assert.deepEqual(calls[0].args,[userId]);
});
test("All Reports combines three owner-scoped sources and includes only posted ledger delta",async()=>{
  const {reader,calls}=fixture();const data=await reader({userId,report:"all",query});
  assert.deepEqual(data.stats,{total:2,successful:1,pending:1,failed:0,value:"2000.01"});
  assert.equal(data.rows[0].walletDelta,"96.53");assert.equal(data.rows[0].amount,"1000.00");
  assert.equal(Object.hasOwn(data.rows[0],"mainWalletBalance"),false);
  assert.doesNotMatch(calls[1].sql,/AS mainWalletBalance/);
  const {sql,args}=calls[1];assert.match(sql,/FROM payment_transactions p WHERE p.user_id=CAST\(\? AS UNSIGNED\)/);assert.match(sql,/FROM payouts p WHERE p.user_id=CAST\(\? AS UNSIGNED\)/);assert.match(sql,/FROM bbps_orders p WHERE p.user_id=CAST\(\? AS UNSIGNED\)/);assert.match(sql,/l.bbps_order_id=r.id/);assert.match(sql,/l.user_id=r.user_id/);assert.match(sql,/SUM\(l.balance_after-l.balance_before\)/);assert.deepEqual(args,[userId,...gatewayCodes,"2026-11-30 18:30:00","2026-12-10 18:30:00",userId,"2026-11-30 18:30:00","2026-12-10 18:30:00",userId,"2026-11-30 18:30:00","2026-12-10 18:30:00",10,0]);
});
test("PG report excludes payout and wallet projection",async()=>{
  const {reader,calls}=fixture();const data=await reader({userId,report:"pg",query});
  assert.equal(Object.hasOwn(data.rows[0],"walletDelta"),false);assert.doesNotMatch(calls[1].sql,/FROM payouts|FROM wallet_ledger_entries/);
});
test("Payout report uses only payout data, no wallet projection",async()=>{
  const {reader,calls}=fixture([{...summary,...pg,kind:"payout",service:"Payout"}]);const data=await reader({userId,report:"payout",query});
  assert.equal(data.rows[0].kind,"payout");assert.equal(Object.hasOwn(data.rows[0],"walletDelta"),false);assert.doesNotMatch(calls[1].sql,/FROM payment_transactions|FROM wallet_ledger_entries/);
});
test("offline source explicitly unavailable, not zero summaries",async()=>{
  for(const report of ["offline"]){const {reader,calls}=fixture();const data=await reader({userId,report,query});assert.equal(data.available,false);assert.equal(data.stats,null);assert.deepEqual(data.rows,[]);assert.equal(calls.length,1);}
});
test("filters and search are parameterized; offset is bounded and correctly calculated",async()=>{
  const {reader,calls}=fixture();await reader({userId,report:"all",query:{...query,kind:"pg",status:"SUCCESS",q:"%_' OR 1=1",page:"3",pageSize:"25"}});
  const {sql,args}=calls[1];assert.doesNotMatch(sql,/OR 1=1|FROM payouts/);assert.match(sql,/status=\?/);assert.deepEqual(args.slice(-4),["SUCCESS","%_' OR 1=1",25,50]);
});
test("empty results are distinct from unavailable data",async()=>{
  const {reader}=fixture([{total:0,successful:0,pending:0,failed:0,totalPaise:"0",id:null}]);const data=await reader({userId,report:"all",query});assert.equal(data.available,true);assert.equal(data.stats.total,0);assert.deepEqual(data.rows,[]);
});
test("export uses the same filters and rejects over-limit results",async()=>{
  const {reader,calls}=fixture([{...summary,total:REPORT_EXPORT_LIMIT+1,...pg}]);await assert.rejects(reader({userId,report:"pg",query:{...query,export:"1"}}),{statusCode:400});assert.deepEqual(calls[1].args.slice(-2),[REPORT_EXPORT_LIMIT,0]);
});
test("paise conversion stays exact beyond JavaScript safe integers",async()=>{
  const {reader}=fixture([{...summary,...pg,amountPaise:"999999999999999999",totalPaise:"999999999999999999"}]);const data=await reader({userId,report:"all",query});assert.equal(data.rows[0].amount,"9999999999999999.99");assert.equal(data.stats.value,"9999999999999999.99");
});

test("admin reports use customer-role scope, without altering customer report authorization", async () => {
  const calls = [];
  const reader = createAdminReportsReader({ gatewayCodes, db: { async execute(sql, args) {
    calls.push({ sql, args });
    return [[{ ...summary, ...pg, customerId: "42", customerName: "Test Customer", mainWalletBalance: "450.25" }]];
  } } });
  const data = await reader({ report: "all", query: { ...query, q: "Test Customer" } });
  assert.equal(data.rows[0].customerName, "Test Customer");
  assert.equal(data.rows[0].mainWalletBalance, "450.25");
  assert.equal(data.rows[0].walletDelta, "96.53");
  assert.match(calls[0].sql, /SELECT l.balance_after FROM wallet_ledger_entries l[\s\S]*ORDER BY l.id DESC LIMIT 1\) AS CHAR\) AS mainWalletBalance/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /cr.slug='US'/);
  assert.doesNotMatch(calls[0].sql, /p.user_id=CAST/);
  assert.match(calls[0].sql, /customerId,customerName/);
  assert.throws(() => parseReportQuery("all", { ...query, trend: "1" }), { statusCode: 400 });
  await assert.rejects(reader({ report: "all", query: { ...query, userId: "42" } }), { statusCode: 400 });
});

test("admin trend counts all statuses and fills empty IST days", async () => {
  const reader = createAdminReportsReader({ gatewayCodes, db: { async execute(sql) {
    assert.ok(sql.includes("DATE_ADD(createdAt, INTERVAL 330 MINUTE)"));
    assert.ok(sql.includes("SUM(status='SUCCESS')"));
    assert.ok(sql.includes("SUM(status='PENDING')"));
    assert.ok(sql.includes("SUM(status='FAILED')"));
    assert.ok(!sql.includes("FROM filtered WHERE status='SUCCESS'"));
    return [[{ date: "2026-12-02", total: "6", successful: "3", pending: "2", failed: "1" }]];
  } } });
  const data = await reader({ report: "pg", query: { from: "2026-12-01", to: "2026-12-03", trend: "1" } });
  assert.deepEqual(data.daily, [
    { date: "2026-12-01", total: 0, successful: 0, pending: 0, failed: 0 },
    { date: "2026-12-02", total: 6, successful: 3, pending: 2, failed: 1 },
    { date: "2026-12-03", total: 0, successful: 0, pending: 0, failed: 0 },
  ]);
});

test("BBPS reports use the distinct owner-scoped order source, not payout records",async()=>{
  const {reader,calls}=fixture([{...summary,...pg,kind:"bbps",service:"Credit Card Bill Payment",gateway:"Inspay",status:"PENDING",rawStatus:"PENDING",needsReconciliation:1}]);
  const data=await reader({userId,report:"bbps",query});
  assert.equal(data.available,true);
  assert.deepEqual(data.coverage,["bbps"]);
  assert.equal(data.rows[0].needsReconciliation,true);
  assert.doesNotMatch(calls[1].sql,/FROM payouts|FROM payment_transactions/);
  assert.match(calls[1].sql,/FROM bbps_orders p WHERE p.user_id=CAST\(\? AS UNSIGNED\)/);
  assert.deepEqual(calls[1].args,[userId,"2026-11-30 18:30:00","2026-12-10 18:30:00",10,0]);
});
test("All Reports BBPS filter excludes PG and payout records",async()=>{
  const {reader,calls}=fixture();
  const data=await reader({userId,report:"all",query:{...query,kind:"bbps"}});
  assert.deepEqual(data.coverage,["bbps"]);
  assert.doesNotMatch(calls[1].sql,/FROM payouts|FROM payment_transactions/);
  assert.match(calls[1].sql,/l.bbps_order_id=r.id/);
});

test("admin historical MAIN balance is scoped to each linked posting, including null and zero, and only All Reports", async () => {
  const calls = [];
  const records = [
    {...summary,...pg,customerId:"42",customerName:"A",mainWalletBalance:"475.25",walletDelta:"96.53"},
    {...summary,...pg,id:"8",kind:"payout",customerId:"43",customerName:"B",mainWalletBalance:"0.00",walletDelta:"-742.00"},
    {...summary,...pg,id:"7",kind:"bbps",customerId:"42",customerName:"A",mainWalletBalance:null,walletDelta:null},
  ];
  const reader = createAdminReportsReader({gatewayCodes, db:{async execute(sql,args) {
    calls.push({sql,args});
    return [records];
  }}});
  for (const queryParams of [query,{...query,export:"1"}]) {
    const result = await reader({report:"all",query:queryParams});
    assert.deepEqual(result.rows.map(row=>row.mainWalletBalance),["475.25","0.00",null]);
    assert.deepEqual(result.rows.map(row=>row.walletDelta),["96.53","-742.00",null]);
    const {sql} = calls.at(-1);
    const projection = sql.slice(sql.indexOf("SELECT l.balance_after FROM wallet_ledger_entries"));
    assert.match(projection,/l.user_id=r.user_id AND l.wallet_balance_type='MAIN'/);
    assert.match(projection,/r.kind='pg' AND l.payment_id=r.id/);
    assert.match(projection,/r.kind='payout' AND l.payout_id=r.id/);
    assert.match(projection,/r.kind='bbps' AND l.bbps_order_id=r.id/);
    assert.match(projection,/ORDER BY l.id DESC LIMIT 1/);
    assert.doesNotMatch(sql,/JOIN user_wallets|COALESCE\(l.balance_after/);
    assert.match(sql,/page_rows AS \(SELECT \* FROM filtered ORDER BY createdAt DESC,kind,id DESC LIMIT \? OFFSET \?\)/);
  }
  for(const report of ["pg","payout","bbps"]) {
    const result=await reader({report,query});
    assert.ok(result.rows.every(row=>!Object.hasOwn(row,"mainWalletBalance")&&!Object.hasOwn(row,"walletDelta")));
    assert.doesNotMatch(calls.at(-1).sql,/FROM wallet_ledger_entries|AS mainWalletBalance/);
  }
});
