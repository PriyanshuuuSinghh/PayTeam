import test from "node:test";
import assert from "node:assert/strict";
import { createCustomerReportsReader, createAdminReportsReader, createAdminInvoiceReader, parseReportQuery, REPORT_EXPORT_LIMIT } from "../src/modules/payments/reports/customerReports.js";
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
  assert.match(calls[0].sql, /SELECT l.balance_after FROM wallet_ledger_entries l[\s\S]*ORDER BY l.id DESC LIMIT 1/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /cr.slug='US'/);
  assert.doesNotMatch(calls[0].sql, /p.user_id=CAST/);
  assert.match(calls[0].sql, /customerId,customerName/);
  assert.throws(() => parseReportQuery("all", { ...query, trend: "1" }), { statusCode: 400 });
  await assert.rejects(reader({ report: "all", query: { ...query, userId: "42" } }), { statusCode: 400 });
});

test("only admin PG report rows expose status check eligibility from the existing capability", async () => {
  const canCheckCalls = [];
  const canCheck = row => {
    canCheckCalls.push(row);
    return row.gateway === "SILVER_PG_1" && ["PENDING", "INITIATED"].includes(row.status);
  };
  const records = [
    { ...summary, ...pg, rawStatus: "PENDING", status: "PENDING" },
    { ...summary, ...pg, id: "10", rawStatus: "INITIATED", status: "PENDING" },
    { ...summary, ...pg, id: "11", gateway: "SILVER_PG_5", rawStatus: "PENDING", status: "PENDING" },
    { ...summary, ...pg, id: "12", rawStatus: "SUCCESS", status: "SUCCESS" },
    { ...summary, ...pg, id: "13", rawStatus: "FAILED", status: "FAILED" },
    { ...summary, ...pg, id: "14", rawStatus: "SUCCESS", status: "PENDING", needsReconciliation: 1 },
    { ...summary, ...pg, id: "15", kind: "bbps", rawStatus: "PENDING", status: "PENDING" },
    { ...summary, ...pg, id: "16", kind: "payout", rawStatus: "PENDING", status: "PENDING" },
  ];
  const db = { execute: async () => [records] };
  const reader = createAdminReportsReader({ db, gatewayCodes, canCheck });
  const result = await reader({ report: "all", query });
  assert.deepEqual(result.rows.map(row => row.statusCheckAvailable),
    [true, true, false, false, false, false, undefined, undefined]);
  assert.deepEqual(canCheckCalls[0], { service: "PG", gateway: "SILVER_PG_1", status: "PENDING" });
  assert.equal(canCheckCalls.length, 6);

  const exported = await reader({ report: "all", query: { ...query, export: "1" } });
  assert.ok(exported.rows.every(row => !Object.hasOwn(row, "statusCheckAvailable")));
  assert.equal(canCheckCalls.length, 6);
  const customer = await createCustomerReportsReader({ db, gatewayCodes, canCheck })({ userId, report: "all", query });
  assert.ok(customer.rows.every(row => !Object.hasOwn(row, "statusCheckAvailable")));
  assert.equal(canCheckCalls.length, 6);
  const unavailable = await createAdminReportsReader({ db, gatewayCodes })({ report: "all", query });
  assert.equal(unavailable.rows[0].statusCheckAvailable, false);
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

test("pending BBPS principal and posted main wallet debit remain separate", async () => {
  const pending = { ...summary, ...pg, kind: "bbps", gateway: "Inspay",
    service: "Credit Card Bill Payment", paymentMethod: "Main Wallet",
    amountPaise: "100000", walletDelta: "-1050.00", status: "PENDING",
    rawStatus: "PENDING", needsReconciliation: 1 };
  const { reader, calls } = fixture([pending]);
  const data = await reader({ userId, report: "all", query: { ...query, kind: "bbps" } });
  assert.equal(data.rows[0].amount, "1000.00");
  assert.equal(data.rows[0].walletDelta, "-1050.00");
  assert.equal(data.rows[0].status, "PENDING");
  assert.equal(data.rows[0].needsReconciliation, true);
  assert.match(calls[1].sql, /p.bill_paise AS amountPaise/);
  assert.match(calls[1].sql, /l.bbps_order_id=r.id/);
});

test("admin invoice reads an exact persisted transaction and reflects refund without provider calls", async () => {
  const calls = [];
  const reader = createAdminInvoiceReader({db: {async execute(sql,args) {
    calls.push({sql,args});
    return [[{id:"5",requestId:"bbps",rawStatus:"REFUNDED",needsReconciliation:0,
      principalPaise:"100000",totalPaise:"105000",walletDelta:"0.00"}]];
  }}});
  const result = await reader({kind:"bbps",id:"5"});
  assert.equal(result.status,"FAILED");
  assert.equal(result.rawStatus,"REFUNDED");
  assert.equal(result.principal,"1000.00");
  assert.equal(result.total,"1050.00");
  assert.equal(result.serviceCharge,"50.00");
  assert.equal(result.walletDelta,"0.00");
  assert.deepEqual(calls[0].args,["5"]);
  assert.match(calls[0].sql,/FROM bbps_orders p JOIN users/);
  assert.match(calls[0].sql,/l.bbps_order_id=p.id/);
  assert.match(calls[0].sql,/WHERE p.id=CAST\(\? AS UNSIGNED\)/);
  for (const input of [{kind:"__proto__",id:"5"},{kind:"pg",id:"1 OR 1=1"},{kind:"pg",id:"18446744073709551616"}])
    await assert.rejects(reader(input),{statusCode:400});
  assert.equal(calls.length,1);
});

test("admin invoices use fixed sources for pay-in and payout and return 404 for missing records", async () => {
  const calls = [];
  const reader = createAdminInvoiceReader({db:{async execute(sql,args){calls.push({sql,args});return [[]]}}});
  for (const kind of ["pg","payout"]) await assert.rejects(reader({kind,id:"999"}),{statusCode:404});
  assert.match(calls[0].sql,/FROM payment_transactions\s+WHERE id=CAST/);
  assert.match(calls[0].sql,/l.payment_id=CAST\(p.id AS UNSIGNED\)/);
  assert.match(calls[1].sql,/FROM payouts p/);
  assert.match(calls[1].sql,/l.payout_id=p.id/);
});

test("admin PG invoice reads real ledger and snapshot columns, never returns checkout credentials", async () => {
  const reader = createAdminInvoiceReader({db:{async execute(sql,args){
    assert.deepEqual(args, ["118"]);
    assert.doesNotMatch(sql, /p\.settlement_status|p\.intended_settlement_mode/);
    assert.match(sql, /calculation_snapshot, provider_response/);
    assert.match(sql, /r.slug='US'/);
    return [[{id:"118", request_id:"PG-118", gateway_code:"SILVER_PG_1",
      status:"SUCCESS", provider_order_id:"PROVIDER-118", payment_link:"private-checkout-link",
      idempotency_payload_hash:"private-hash", checkout_issued:1, reconciliation_required:0,
      requested_amount_paise:"100000", payable_amount_paise:"100000", wallet_credit_paise:"98000",
      cashback_paise:"0", reward_points:"0", coins_earned:"1000.000000",
      currency:"INR", calculation_snapshot:null, provider_response:{secret:"private-provider"},
      customerId:"19",customerName:"Test customer",customerMobile:"9999999999",
      invoiceCreatedAt:"2026-12-21T09:06:32Z", walletDelta:"980.00"}]];
  }}});
  const data = await reader({kind:"pg",id:"118"});
  assert.equal(data.payment.walletCredit,"980.00");
  assert.equal(data.payment.settlementStatus,"SETTLED");
  assert.equal(data.payment.walletCredited,true);
  assert.equal(data.customerId,"19");
  assert.equal(data.payment.providerOrderId,"PROVIDER-118");
  assert.doesNotMatch(JSON.stringify(data),/private-|payment_url|provider_response|calculation_snapshot/);
});

test("admin PG invoice retains hosted T+1 holding and verified charges", async () => {
  const row = { id:"118", request_id:"PG-118", gateway_code:"SILVER_PG_2",
    status:"SUCCESS", provider_order_id:"P-118", reconciliation_required:0,
    requested_amount_paise:"100000", payable_amount_paise:"100000", wallet_credit_paise:"98000",
    calculation_snapshot:{policy:"PG5_HOSTED_METHODS_V2",settlementType:"T_PLUS_1",methods:[]},
    provider_response:{status:"SUCCESS",settlementStatus:"AWAITING_RELEASE",
      appliedPricing:{walletCredit:"980.00",serviceCharge:"20.00",totalCharges:"20.00",coinsEarned:"1000.000000"}},
    customerId:"19",invoiceCreatedAt:"2026-12-21T09:06:32Z",walletDelta:null };
  const reader = createAdminInvoiceReader({db:{execute:async()=>[[row]]}});
  const result = await reader({kind:"pg",id:"118"});
  assert.equal(result.payment.settlementStatus,"AWAITING_RELEASE");
  assert.equal(result.payment.settlementType,"T_PLUS_1");
  assert.equal(result.payment.walletCredit,"980.00");
  assert.equal(result.payment.serviceCharge,"20.00");
  assert.equal(result.payment.walletCredited,false);
  assert.equal(result.walletDelta,null);
});
