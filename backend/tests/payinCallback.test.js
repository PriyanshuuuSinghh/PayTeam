import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { once } from "node:events";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import { createPayinCallbackRouter, createPayinCallbackThrottle } from "../src/modules/payments/payin/payinCallback.routes.js";
import { parsePayinCallback, callbackOperator, recordPayinCallback, verifiedPg1StatusOperator } from "../src/modules/payments/payin/payinCallback.js";
const body={product_name:"nixasilver1",status:"SUCCESS",requestId:"synthetic-request",orderId:"synthetic-order",amount:"1001.00",
  charges:"3.00",settlement_amount:"998.00",utr:"synthetic-utr",payment_mode:"CARD",network:"VISA",subtype:"consumer",
  beneficiaryName:"Synthetic Customer",emailId:"test@example.com",mobileNumber:"0000000000",card_last4:"0000"};
const subtypes=["business","commercial"];
test("classify only documented operator evidence and omit customer/card data",()=>{
  for(const network of ["VISA","RUPAY","MASTERCARD"]){
    assert.equal(callbackOperator(parsePayinCallback({...body,network}),subtypes),network);
    for(const subtype of subtypes) assert.equal(callbackOperator(parsePayinCallback({...body,network,subtype}),subtypes),"CORPORATE");
  }
  assert.equal(callbackOperator(parsePayinCallback({...body,payment_mode:"UPI",network:null,subtype:null}),subtypes),"UPI");
  for(const patch of [{subtype:null},{subtype:"unknown"},{network:"unknown"},{payment_mode:"NETBANKING"},{payment_mode:"UPI"}]){
    assert.equal(callbackOperator(parsePayinCallback({...body,...patch}),subtypes),null);
  }
  const parsed=parsePayinCallback(body);
  for(const field of ["beneficiaryName","emailId","mobileNumber","card_last4"]) assert.equal(Object.hasOwn(parsed,field),false);
  assert.throws(()=>parsePayinCallback({...body,amount:"-100"}),{statusCode:400});
});
test("receipt checks immutable order and deduplicates callback evidence",async()=>{
  let inserts=0;
  const db={async execute(sql,args){
    if(sql.startsWith("SELECT")) return [[{id:"1",provider_order_id:body.orderId,payable:"100100"}]];
    assert.match(sql,/INSERT INTO payment_callback_events/);
    assert.match(sql,/,0,\x27RECEIVED\x27/);
    assert.equal(args[0],"1");assert.equal(args[2].length,64);
    assert.equal(JSON.parse(args[5]).network,"VISA");
    if(++inserts>1) throw Object.assign(Error("duplicate"),{code:"ER_DUP_ENTRY"});
    return [{affectedRows:1}];
  }};
  await recordPayinCallback(db,parsePayinCallback(body));await recordPayinCallback(db,parsePayinCallback(body));
  await assert.rejects(recordPayinCallback(db,parsePayinCallback({...body,amount:"1002.00"})),{statusCode:409});
  assert.equal(inserts,2);
});
test("unsigned callback cannot authorize a method; only trusted status details can",()=>{
  const p=parsePayinCallback(body),snapshot={corporateSubtypes:subtypes};
  const evidence={...p,paymentMode:"CARD"};
  assert.equal(verifiedPg1StatusOperator(evidence,snapshot),null);
  const full={...evidence,methodDetails:{paymentMode:"CARD",network:"VISA",subtype:"consumer"}};
  assert.equal(verifiedPg1StatusOperator(full,snapshot),"VISA");
  assert.equal(verifiedPg1StatusOperator({...full,paymentMode:"MASTERCARD"},snapshot),null);
  assert.equal(verifiedPg1StatusOperator({...full,methodDetails:{...full.methodDetails,subtype:null}},snapshot),null);
  assert.equal(verifiedPg1StatusOperator({...full,settlementAmount:"997.00"},snapshot),null);
  assert.equal(verifiedPg1StatusOperator({...evidence,paymentMode:"UPI"},snapshot),"UPI");
  for (const mode of ["CARD", "credit_card", "debit_card", "CREDIT_CARD", "DEBIT_CARD", "VISA"]) {
    assert.equal(verifiedPg1StatusOperator({...full,paymentMode:mode},snapshot),"VISA");
    assert.equal(verifiedPg1StatusOperator({...full,paymentMode:mode,methodDetails:{paymentMode:"UPI",network:null,subtype:null}},snapshot),null);
  }
  for (const mode of ["NETBANKING", "net_banking", "unrecognized", "UPI"])
    assert.equal(verifiedPg1StatusOperator({...full,paymentMode:mode},snapshot),null);
  for (const charges of ["NaN", "-3", "3.001", "Infinity"])
    assert.equal(verifiedPg1StatusOperator({...full,charges},snapshot),null);
  assert.equal(verifiedPg1StatusOperator({...full,amount:undefined},snapshot),null);
});

 test("callback receipt limiter bounds shared work and fails closed", async () => {
  let count = 599;
  const throttle = createPayinCallbackThrottle({
    getPrefix: () => "payteam:test",
    getClient: async () => ({ async eval(script, options) {
      assert.match(script, /INCR/);
      assert.match(script, /EXPIRE/);
      assert.deepEqual(options, { keys: ["payteam:test:payin:callback:receipts"], arguments: ["60"] });
      return ++count;
    } }),
  });
  await throttle();
  await assert.rejects(throttle(), { statusCode: 429, code: "PAYIN_CALLBACK_RATE_LIMITED" });
  const offline = createPayinCallbackThrottle({ getClient: async () => { throw Error("private storage failure"); } });
  await assert.rejects(offline(), { statusCode: 503, code: "PAYIN_CALLBACK_UNAVAILABLE" });
  const invalid = createPayinCallbackThrottle({ getPrefix: () => "payteam:test", getClient: async () => ({ eval: async () => null }) });
  await assert.rejects(invalid(), { statusCode: 503 });
});

test("shared receipt routes documented products, normalizes instrument aliases and rejects unknown products", async () => {
  for (const [product_name, gateway] of [
    ["nixasilver1", "SILVER_PG_1"],
    ["nixasilver3", "SILVER_PG_3"],
    ["nixasilver5", "SILVER_PG_5"],
  ]) {
    const db = { async execute(sql, args) {
      if (sql.startsWith("SELECT")) {
        assert.deepEqual(args, [gateway, body.requestId]);
        return [[{ id: "1", provider_order_id: body.orderId, payable: "100100" }]];
      }
      assert.equal(args[1], gateway);
      assert.match(sql, /,0,'RECEIVED'/);
      assert.equal(JSON.parse(args[5]).operatorHint, "VISA");
      return [{ affectedRows: 1 }];
    }};
    await recordPayinCallback(db, parsePayinCallback({ ...body, product_name, payment_mode: "credit_card" }));
    if (gateway !== "SILVER_PG_1")
      await assert.rejects(recordPayinCallback(db, parsePayinCallback({ ...body, product_name }), true), { statusCode: 400 });
  }
  for (const product_name of ["nixasilver4", undefined, "paytm_pos"])
    await assert.rejects(recordPayinCallback({}, parsePayinCallback({ ...body, product_name })), { statusCode: 400 });
  assert.equal(callbackOperator(parsePayinCallback({ ...body, payment_mode: "debit_card" }), subtypes), "VISA");
  assert.equal(callbackOperator(parsePayinCallback({ ...body, payment_mode: "net_banking" }), subtypes), null);
});

test("HTTP callback receipt is gated, matches products and never writes a wallet", async () => {
  const writes = [];
  let throttles = 0;
  const env = { PAYTEAM_PAYIN_CALLBACKS_ENABLED: "false" };
  const db = { async execute(sql, args) {
    if (sql.startsWith("SELECT")) return [[{ id: "1", provider_order_id: body.orderId, payable: "100100" }]];
    assert.match(sql, /^INSERT INTO payment_callback_events/);
    writes.push(args);
    return [{ affectedRows: 1 }];
  }};
  const app = express();
  app.use(express.json({ limit: "16kb" }));
  app.use("/api/payments/callbacks", createPayinCallbackRouter({ db, env, throttle: async () => { throttles++; } }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const send = (path, payload) => fetch(`http://127.0.0.1:${server.address().port}/api/payments/callbacks/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    assert.equal((await send("nixasoft", body)).status, 503);
    assert.equal(writes.length, 0);
    env.PAYTEAM_PAYIN_CALLBACKS_ENABLED = "true";
    for (const product_name of ["nixasilver1", "nixasilver3", "nixasilver5"]) {
      const response = await send("nixasoft", { ...body, product_name });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { success: true });
    }
    assert.equal(writes.length, 3);
    assert.equal((await send("nixasoft", { ...body, orderId: "wrong-order" })).status, 409);
    assert.equal((await send("silver-1", { ...body, product_name: "nixasilver3" })).status, 400);
    assert.equal(writes.length, 3);
    assert.equal((await send("silver-1", { ...body, product_name: undefined })).status, 200);
    const previousThrottles = throttles;
    const previousWrites = writes.length;
    env.PAYTEAM_PG1_CALLBACK_PRICING = "true";
    for (const key of ["APP_ENV", "NODE_ENV"]) {
      env[key] = "production";
      for (const path of ["nixasoft", "silver-1"])
        assert.equal((await send(path, body)).status, 503);
      delete env[key];
    }
    assert.equal(throttles, previousThrottles);
    assert.equal(writes.length, previousWrites);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
