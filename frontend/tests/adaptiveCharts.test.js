import test from "node:test";
import assert from "node:assert/strict";
import { chartScale, chartMode, chartFraction, seriesSegments, hourlyRows } from "../src/myapp/admin/components/analytics/chartSeries.js";

test("single day comparisons are bars rather than isolated line points",()=>{
  const rows=[{current:76,previous:92}];
  assert.equal(chartMode(rows),"comparison");
  assert.deepEqual(chartScale(rows,true),{maximum:100n,step:20n});
  assert.equal(chartFraction(76,100n),.76);
  assert.equal(chartFraction(92,100n),.92);
  assert.equal(chartMode([{current:0}]),"comparison");
  assert.equal(chartMode([{current:1}],true),"comparison");
});
test("multi-day trends and intentional distribution bars remain distinct",()=>{
  const rows=[{current:0},{current:15},{current:12}];
  assert.equal(chartMode(rows),"trend");
  assert.equal(chartMode(rows,true),"bars");
  assert.equal(chartMode([]),"empty");
  assert.equal(chartMode([{current:null,previous:null}]),"empty");
});
test("an early hourly observation keeps 24 slots and uses bars until a trend exists",()=>{
  const rows=hourlyRows([{current:{attempts:3},previous:{attempts:2}}],"attempts");
  assert.equal(rows.length,24);
  assert.equal(chartMode(rows),"bars");
  assert.equal(rows[1].current,null);
  assert.equal(rows[23].previous,null);
  assert.equal(chartMode(hourlyRows([],"attempts")),"empty");
});
test("line/area segments break at missing records but retain recorded zeroes",()=>{
  const rows=[{current:0},{current:5},{current:null},{current:7},{current:0},{current:null}];
  assert.deepEqual(seriesSegments(rows,"current"),[
    [{index:0,value:0},{index:1,value:5}],
    [{index:3,value:7},{index:4,value:0}],
  ]);
  assert.deepEqual(seriesSegments(rows,"previous"),[]);
});
test("axis remains tight and exact for zero, small counts, large paise and coin units",()=>{
  assert.deepEqual(chartScale([{current:1}],false),{maximum:1n,step:1n});
  assert.deepEqual(chartScale([{current:0,previous:900}],false),{maximum:0n,step:0n});
  for(const value of [1n,7n,76n,92n,234n,1234567n,9007199254740999999n]){
    const {maximum,step}=chartScale([{current:value}],false);
    assert.ok(maximum>=value);
    assert.ok(maximum/step<=5n);
    assert.ok(maximum-value<step);
    assert.equal(chartFraction(maximum,maximum),1);
    assert.ok(chartFraction(value,maximum)<=1);
  }
  assert.equal(chartFraction(0n,0n),0);
});
