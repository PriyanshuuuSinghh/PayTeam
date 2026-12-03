import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createPg5SettlementWorker } from "./pg5SettlementWorker.js";

async function until(predicate) {
  const end = Date.now() + 3000;
  while (!predicate()) { if (Date.now() >= end) throw Error("Worker did not complete test condition"); await sleep(5); }
}

test("worker releases due T+1 first, verifies provider orders, isolates per-order errors and shuts down", async t => {
  const calls = [], errors = [];
  const repository = {
    async listProviderSettlementJobs(kind) { return kind === "release" ? [{id:"1",requestId:"due-1"}] : [{id:"2",userId:"52",requestId:"pending-1"},{id:"3",userId:"53",requestId:"pending-2"}]; },
    async releaseProviderT1(row) { calls.push(["release",row.requestId]); },
  };
  const service = { async refresh(row) { calls.push(["verify",row.requestId]); if(row.requestId === "pending-1") throw Object.assign(Error("sensitive payload"), {code:"PG5_RECONCILIATION_REQUIRED"}); } };
  const worker = createPg5SettlementWorker({repository,service,intervalMs:100,onError:(...args)=>errors.push(args)});
  t.after(()=>worker.stop()); worker.start(); worker.start();
  await until(()=>calls.length>=3); await worker.stop();
  assert.deepEqual(calls.slice(0,3),[["release","due-1"],["verify","pending-1"],["verify","pending-2"]]);
  assert.equal(errors[0][1].code,"PG5_RECONCILIATION_REQUIRED"); assert.ok(!JSON.stringify(errors).includes("sensitive payload"));
  const count=calls.length; await sleep(130); assert.equal(calls.length,count);
});

test("cursor progresses through a full batch even on unresolved jobs; sweeps do not overlap", async t=>{
  const cursors=[],seen=[]; let active=0,maxActive=0;
  const repository={async listProviderSettlementJobs(kind,afterId){
    if(kind === "release") return [];
    cursors.push(afterId);
    if(afterId === "0") return Array.from({length:10},(_,i)=>({id:String(i+1),userId:"52",requestId:String(i+1)}));
    return [{id:"11",userId:"52",requestId:"11"}];
  },async releaseProviderT1(){throw Error("unexpected release");}};
  const service={async refresh(row){ active++;maxActive=Math.max(active,maxActive);try{await sleep(2);seen.push(row.requestId);throw Error("unresolved");}finally{active--;}}};
  const worker=createPg5SettlementWorker({repository,service,intervalMs:10,onError:()=>{}});
  t.after(()=>worker.stop());worker.start(); await until(()=>seen.includes("11")); await worker.stop();
  assert.deepEqual(cursors.slice(0,2),["0","10"]);assert.equal(maxActive,1);assert.equal(active,0);
});

test("restart scans persisted work again; stopping waits for an in-flight operation", async t=>{
  let unblock,started=0,finished=0;const gate=new Promise(resolve=>{unblock=resolve;});
  const repository={async listProviderSettlementJobs(kind){return kind === "release" ? [{id:"1",requestId:"due"}] : [];},async releaseProviderT1(){started++;await gate;finished++;}};
  const worker=createPg5SettlementWorker({repository,service:{async refresh(){}},intervalMs:100,onError:()=>{}});
  t.after(async()=>{unblock();await worker.stop();});worker.start();await until(()=>started===1);
  let stopped=false;const stopping=worker.stop().then(()=>{stopped=true;});await sleep(10);assert.equal(stopped,false);
  unblock();await stopping;assert.equal(finished,1);worker.start();await until(()=>finished===2);await worker.stop();
});
