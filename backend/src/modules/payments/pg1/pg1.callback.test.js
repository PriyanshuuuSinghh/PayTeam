import assert from "node:assert/strict";
import { test } from "node:test";
import { createPg1CallbackThrottle } from "./pg1.callback.routes.js";
import { parsePg1Callback, callbackOperator, recordPg1Callback, verifiedPg1StatusOperator } from "./pg1.callback.js";
const body={status:"SUCCESS",requestId:"synthetic-request",orderId:"synthetic-order",amount:"1001.00",
  charges:"3.00",settlement_amount:"998.00",utr:"synthetic-utr",payment_mode:"CARD",network:"VISA",subtype:"consumer",
  beneficiaryName:"Synthetic Customer",emailId:"test@example.com",mobileNumber:"0000000000",card_last4:"0000"};
const subtypes=["business","commercial"];
test("classify only documented operator evidence and omit customer/card data",()=>{
  for(const network of ["VISA","RUPAY","MASTERCARD"]){
    assert.equal(callbackOperator(parsePg1Callback({...body,network}),subtypes),network);
    for(const subtype of subtypes) assert.equal(callbackOperator(parsePg1Callback({...body,network,subtype}),subtypes),"CORPORATE");
  }
  assert.equal(callbackOperator(parsePg1Callback({...body,payment_mode:"UPI",network:null,subtype:null}),subtypes),"UPI");
  for(const patch of [{subtype:null},{subtype:"unknown"},{network:"unknown"},{payment_mode:"NETBANKING"},{payment_mode:"UPI"}]){
    assert.equal(callbackOperator(parsePg1Callback({...body,...patch}),subtypes),null);
  }
  const parsed=parsePg1Callback(body);
  for(const field of ["beneficiaryName","emailId","mobileNumber","card_last4"]) assert.equal(Object.hasOwn(parsed,field),false);
  assert.throws(()=>parsePg1Callback({...body,amount:"-100"}),{statusCode:400});
});
test("receipt checks immutable order and deduplicates callback evidence",async()=>{
  let inserts=0;
  const db={async execute(sql,args){
    if(sql.startsWith("SELECT")) return [[{id:"1",provider_order_id:body.orderId,payable:"100100"}]];
    assert.match(sql,/INSERT INTO payment_callback_events/);
    assert.match(sql,/,0,\x27RECEIVED\x27/);
    assert.equal(args[0],"1");assert.equal(args[1].length,64);
    assert.equal(JSON.parse(args[4]).network,"VISA");
    if(++inserts>1) throw Object.assign(Error("duplicate"),{code:"ER_DUP_ENTRY"});
    return [{affectedRows:1}];
  }};
  await recordPg1Callback(db,parsePg1Callback(body));await recordPg1Callback(db,parsePg1Callback(body));
  await assert.rejects(recordPg1Callback(db,parsePg1Callback({...body,amount:"1002.00"})),{statusCode:409});
  assert.equal(inserts,2);
});
test("unsigned callback cannot authorize a method; only trusted status details can",()=>{
  const p=parsePg1Callback(body),snapshot={corporateSubtypes:subtypes};
  const evidence={...p,paymentMode:"CARD"};
  assert.equal(verifiedPg1StatusOperator(evidence,snapshot),null);
  const full={...evidence,methodDetails:{paymentMode:"CARD",network:"VISA",subtype:"consumer"}};
  assert.equal(verifiedPg1StatusOperator(full,snapshot),"VISA");
  assert.equal(verifiedPg1StatusOperator({...full,paymentMode:"MASTERCARD"},snapshot),null);
  assert.equal(verifiedPg1StatusOperator({...full,methodDetails:{...full.methodDetails,subtype:null}},snapshot),null);
  assert.equal(verifiedPg1StatusOperator({...full,settlementAmount:"997.00"},snapshot),null);
  assert.equal(verifiedPg1StatusOperator({...evidence,paymentMode:"UPI"},snapshot),"UPI");
});

 test("callback receipt limiter bounds shared work and fails closed", async () => {
  let count = 599;
  const throttle = createPg1CallbackThrottle({
    getPrefix: () => "payteam:test",
    getClient: async () => ({ async eval(script, options) {
      assert.match(script, /INCR/);
      assert.match(script, /EXPIRE/);
      assert.deepEqual(options, { keys: ["payteam:test:payin:pg1:callback:receipts"], arguments: ["60"] });
      return ++count;
    } }),
  });
  await throttle();
  await assert.rejects(throttle(), { statusCode: 429, code: "PG1_CALLBACK_RATE_LIMITED" });
  const offline = createPg1CallbackThrottle({ getClient: async () => { throw Error("private storage failure"); } });
  await assert.rejects(offline(), { statusCode: 503, code: "PG1_CALLBACK_UNAVAILABLE" });
  const invalid = createPg1CallbackThrottle({ getPrefix: () => "payteam:test", getClient: async () => ({ eval: async () => null }) });
  await assert.rejects(invalid(), { statusCode: 503 });
});
