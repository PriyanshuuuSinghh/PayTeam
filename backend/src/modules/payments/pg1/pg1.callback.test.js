import assert from "node:assert/strict";
import { test } from "node:test";
import { authenticatePg1Callback, parsePg1Callback, callbackOperator, recordPg1Callback, verifiedPg1CallbackOperator } from "./pg1.callback.js";
const body={status:"SUCCESS",requestId:"synthetic-request",orderId:"synthetic-order",amount:"1001.00",
  charges:"3.00",settlement_amount:"998.00",utr:"synthetic-utr",payment_mode:"CARD",network:"VISA",subtype:"consumer",
  beneficiaryName:"Synthetic Customer",emailId:"test@example.com",mobileNumber:"0000000000",card_last4:"0000"};
const subtypes=["business","commercial"];
test("callback requires separately confirmed server-to-server authentication",()=>{
  const env={NIXASOFT_SILVER_PG_1_CALLBACK_AUTH_CONFIRMED:"true",NIXASOFT_SILVER_PG_1_CALLBACK_SECRET:"synthetic-test-secret-not-a-real-key-123"};
  assert.doesNotThrow(()=>authenticatePg1Callback("Bearer "+env.NIXASOFT_SILVER_PG_1_CALLBACK_SECRET,env));
  assert.throws(()=>authenticatePg1Callback("Bearer wrong",env),{statusCode:401});
  assert.throws(()=>authenticatePg1Callback(undefined,env),{statusCode:401});
  assert.throws(()=>authenticatePg1Callback("Bearer "+env.NIXASOFT_SILVER_PG_1_CALLBACK_SECRET,{...env,NIXASOFT_SILVER_PG_1_CALLBACK_AUTH_CONFIRMED:"false"}),{statusCode:503});
});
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
    assert.equal(args[0],"1");assert.equal(args[1].length,64);
    assert.equal(JSON.parse(args[4]).network,"VISA");
    if(++inserts>1) throw Object.assign(Error("duplicate"),{code:"ER_DUP_ENTRY"});
    return [{affectedRows:1}];
  }};
  await recordPg1Callback(db,parsePg1Callback(body));await recordPg1Callback(db,parsePg1Callback(body));
  await assert.rejects(recordPg1Callback(db,parsePg1Callback({...body,amount:"1002.00"})),{statusCode:409});
  assert.equal(inserts,2);
});
test("only corroborated, consistent authenticated callback evidence resolves a method",async()=>{
  const p=parsePg1Callback(body),row={id:"1",request_id:p.requestId},snapshot={corporateSubtypes:subtypes};
  const evidence={...p,paymentMode:"CARD"};
  const run=(payloads,verified=evidence)=>verifiedPg1CallbackOperator({async execute(sql,args){
    assert.match(sql,/authentication_verified=1/);assert.match(sql,/FOR SHARE$/);
    assert.deepEqual(args,["1",p.requestId,p.orderId]);return [payloads.map(payload=>({payload}))];
  }},row,verified,snapshot);
  assert.equal(await run([p]),"VISA");
  assert.equal(await run([p,p]),"VISA");
  assert.equal(await run([]),null);
  assert.equal(await run([p,{...p,network:"RUPAY"}]),null);
  assert.equal(await run([{...p,subtype:null}]),null);
  assert.equal(await run([p],{...evidence,paymentMode:"UPI"}),null);
  assert.equal(await run([p],{...evidence,paymentMode:"MASTERCARD"}),null);
  assert.equal(await run([p],{...evidence,settlementAmount:"997.00"}),null);
});
