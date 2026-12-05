import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createPg5SettlementWorker } from "./pg5SettlementWorker.js";
import { createSilverPg5Provider } from "./silverPg5.provider.js";
import { createSilverPg5Service } from "./silverPg5.service.js";
import { pg5Failure } from "./pg5Diagnostics.js";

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

const diagnosticFixture = { id: "2", userId: "52", requestId: "private-order-7642" };

for (const [name, status, body, failure, expected] of [
  ["provider HTTP rejection", 403, { message: "token private-secret" }, null,
    { stage: "provider_status", code: "PG5_PROVIDER_OUTCOME_UNKNOWN", httpStatus: 403, providerReason: "AUTH_REJECTED" }],
  ["malformed provider status response", 200, [], null,
    { stage: "provider_status", code: "PG5_INVALID_RESPONSE" }],
  ["database status-update failure", 200, { requestId: diagnosticFixture.requestId, orderId: "order-fixture", service: "PG5-FIXTURE", amount: "1.00", status: "PENDING" },
    pg5Failure(Object.assign(Error("private SQL parameters"), { code: "ER_LOCK_DEADLOCK" }), "verify_status_update"),
    { stage: "verify_status_update", code: "ER_LOCK_DEADLOCK" }],
]) {
  test(`worker reports ${name} without exposing raw data`, async t => {
    const logs = [];
    const repository = {
      async listProviderSettlementJobs(kind) { return kind === "verify" ? [diagnosticFixture] : []; },
      async findOwned() { return { status: "PENDING", request_id: diagnosticFixture.requestId, provider_order_id: "order-fixture", payable_amount_paise: "100" }; },
      async applyVerifiedStatus() { assert.ok(failure); throw failure; },
      async markUncertain() {},
    };
    const provider = createSilverPg5Provider({ env: {
      NIXASOFT_SILVER_PG_5_API_TOKEN: "unit-provider-token", NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "PG5-FIXTURE",
    }, fetchImpl: async () => Response.json(body, { status }) });
    const service = createSilverPg5Service({ repository, provider });
    const worker = createPg5SettlementWorker({ repository, service, onError: (_label, fields) => logs.push(fields) });
    t.after(() => worker.stop());
    worker.start();
    await until(() => logs.length === 1);
    await worker.stop();
    assert.deepEqual(logs, [{ kind: "verify", requestSuffix: "…7642", ...expected }]);
    await assert.rejects(service.refresh(diagnosticFixture), { code: "PG5_RECONCILIATION_REQUIRED" });
  });
}

test("worker separates release query failure from row wallet failure and rejects invented codes", async t => {
  const logs = [];
  let queries = 0;
  const repository = {
    async listProviderSettlementJobs(kind) {
      if (kind !== "release") return [];
      if (++queries === 1) throw Object.assign(Error("private params"), { code: "ER_BAD_FIELD_ERROR" });
      return [diagnosticFixture];
    },
    async releaseProviderT1() { throw pg5Failure(Object.assign(Error("private payload"), { code: "PG5_SECRET_TOKEN_1234" }), "wallet_posting"); },
  };
  const worker = createPg5SettlementWorker({ repository, service: {}, intervalMs: 30, onError: (_label, fields) => logs.push(fields) });
  t.after(() => worker.stop());
  worker.start();
  await until(() => logs.length >= 2);
  await worker.stop();
  assert.deepEqual(logs.slice(0, 2), [
    { kind: "release", stage: "job_query", code: "ER_BAD_FIELD_ERROR" },
    { kind: "release", stage: "wallet_posting", code: "PG5_JOB_ERROR", requestSuffix: "…7642" },
  ]);
});
