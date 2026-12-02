import assert from "node:assert/strict";
import { test } from "node:test";
import { isRoundAmount, nearbyAmounts } from "./pg5AmountOptions.js";
test("round amounts yield five unique nearby positive non-round alternatives",()=>{
  for(const amount of ["10","1000","1000.00","9999999990"]){
    const options=nearbyAmounts(amount,()=>0.5);
    assert.equal(options.length,5); assert.equal(new Set(options).size,5);
    assert.ok(options.every(value=>Number(value)>0 && Math.abs(Number(value)-Number(amount))<=5 && !isRoundAmount(value)));
  }
  assert.deepEqual(nearbyAmounts("1001"),[]);
  assert.deepEqual(nearbyAmounts("10.01"),[]);
});
