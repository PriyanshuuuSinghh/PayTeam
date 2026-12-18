import { pg5Failure } from "../src/modules/payments/payin/pg5Diagnostics.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createPayinSettlementWorker } from "../src/modules/payments/payin/settlementWorker.js";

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
  const worker = createPayinSettlementWorker({repository,service,intervalMs:100,onError:(...args)=>errors.push(args)});
  t.after(()=>worker.stop()); worker.start(); worker.start();
  await until(()=>calls.length>=3); await worker.stop();
  assert.deepEqual(calls.slice(0,3),[["release","due-1"],["verify","pending-1"],["verify","pending-2"]]);
  assert.equal(errors[0][1].code,"PG5_RECONCILIATION_REQUIRED"); assert.ok(!JSON.stringify(errors).includes("sensitive payload"));
  const count=calls.length; await sleep(130); assert.equal(calls.length,count);
});

test("review-only rows do not stop other releases or verifications", async t => {
  const processed = [], errors = [];
  const repository = {
    async listProviderSettlementJobs(kind) {
      return [{ id: "1", requestId: "private-" + kind }, { id: "2", requestId: "eligible" }];
    },
    async releaseProviderT1({ requestId }) {
      if (requestId !== "eligible") throw Object.assign(Error("private"), { code: "PG5_RECOVERY_REVIEW" });
      processed.push("release");
    },
  };
  const service = {
    async refresh({ requestId }) {
      if (requestId !== "eligible") throw Object.assign(Error("private"), { code: "FINANCIAL_KYC_REQUIRED" });
      processed.push("verify");
    },
  };
  const worker = createPayinSettlementWorker({ repository, service, onError: (_, detail) => errors.push(detail) });
  t.after(() => worker.stop());
  worker.start();
  await until(() => processed.length === 2);
  assert.deepEqual(processed, ["release", "verify"]);
  assert.deepEqual(errors.map(e => e.code), ["PG5_RECOVERY_REVIEW", "FINANCIAL_KYC_REQUIRED"]);
  assert.ok(errors.every(e => e.paymentId === "1" && e.stage === "eligibility_review"));
  assert.ok(!JSON.stringify(errors).includes("private"));
});

test("unchanged eligibility holds are retried without repeated alerts and recover on approval", async t => {
  let time = 0, calls = 0, approved = false, recovered = false;
  const errors = [];
  const worker = createPayinSettlementWorker({
    now: () => time, intervalMs: 10, onError: (_, event) => errors.push(event),
    repository: { async listProviderSettlementJobs(kind) {
      return kind === "release" && !recovered ? [{ id: "7", requestId: "sensitive" }] : [];
    }, async releaseProviderT1() {
      calls++;
      if (!approved) throw Object.assign(Error("private"), { code: "FINANCIAL_KYC_REQUIRED" });
      recovered = true;
    } },
  });
  t.after(() => worker.stop());
  worker.start();
  await until(() => errors.length === 1);
  time = 1800000;
  await until(() => calls === 2);
  assert.equal(errors.length, 1);
  approved = true;
  time += 1800000;
  await until(() => recovered);
  assert.equal(calls, 3);
  assert.doesNotMatch(JSON.stringify(errors), /sensitive|private/);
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
  const worker=createPayinSettlementWorker({repository,service,intervalMs:10,onError:()=>{}});
  t.after(()=>worker.stop());worker.start(); await until(()=>seen.includes("11")); await worker.stop();
  assert.deepEqual(cursors.slice(0,2),["0","10"]);assert.equal(maxActive,1);assert.equal(active,0);
});

test("restart scans persisted work again; stopping waits for an in-flight operation", async t=>{
  let unblock,started=0,finished=0;const gate=new Promise(resolve=>{unblock=resolve;});
  const repository={async listProviderSettlementJobs(kind){return kind === "release" ? [{id:"1",requestId:"due"}] : [];},async releaseProviderT1(){started++;await gate;finished++;}};
  const worker=createPayinSettlementWorker({repository,service:{async refresh(){}},intervalMs:100,onError:()=>{}});
  t.after(async()=>{unblock();await worker.stop();});worker.start();await until(()=>started===1);
  let stopped=false;const stopping=worker.stop().then(()=>{stopped=true;});await sleep(10);assert.equal(stopped,false);
  unblock();await stopping;assert.equal(finished,1);worker.start();await until(()=>finished===2);await worker.stop();
});

test("failed verification is grouped and backed off; other orders and releases continue", async t => {
  let clock = 0, sweeps = 0;
  const calls = [], errors = [];
  const repository = {
    async listProviderSettlementJobs(kind) {
      if (kind === "release") return [{ id: "9", requestId: "due" }];
      sweeps++;
      return [{ id: "1", requestId: "bad-1", userId: "1" }, { id: "2", requestId: "bad-2", userId: "2" }, { id: "3", requestId: "healthy", userId: "3" }];
    },
    async releaseProviderT1() { calls.push("release"); },
  };
  const service = { async refresh(row) {
    calls.push(row.requestId);
    if (row.requestId.startsWith("bad")) throw Object.assign(new Error("private"), { code: "PG5_RECONCILIATION_REQUIRED" });
  } };
  const worker = createPayinSettlementWorker({ repository, service, intervalMs: 20, retryDelayMs: 100, gatewayCode: "SILVER_PG_5", now: () => clock, onError: (...args) => errors.push(args) });
  t.after(() => worker.stop()); worker.start();
  await until(() => sweeps >= 3 && calls.filter(x => x === "healthy").length >= 3);
  assert.equal(calls.filter(x => x === "bad-1").length, 1);
  assert.equal(calls.filter(x => x === "bad-2").length, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0][1].count, 2);
  assert.equal(errors[0][1].gatewayCode, "SILVER_PG_5");
  assert.ok(calls.filter(x => x === "release").length >= 3);
  clock = 100;
  await until(() => errors.length === 2);
  assert.equal(calls.filter(x => x === "bad-1").length, 2);
  clock = 299;
  const before = sweeps;
  await until(() => sweeps >= before + 2);
  assert.equal(errors.length, 2);
  clock = 300;
  await until(() => errors.length === 3);
  assert.equal(calls.filter(x => x === "bad-1").length, 3);
  await worker.stop();
});

test("worker groups verification failures by safe internal cause, never raw messages", async t => {
  const errors = [];
  const repository = { async listProviderSettlementJobs(kind) {
    return kind === "release" ? [] : [{ id: "1", requestId: "one", userId: "1" }, { id: "2", requestId: "two", userId: "1" }];
  }};
  const service = { async refresh(row) {
    throw Object.assign(new Error("private response"), {
      code: "PG5_RECONCILIATION_REQUIRED",
      verificationCause: row.requestId === "one" ? "PG5_STATUS_SERVICE_MISMATCH" : "PG5_EVIDENCE_MISMATCH",
      verificationStage: row.requestId === "one" ? "provider_status" : "apply_verified_status",
    });
  }};
  const worker = createPayinSettlementWorker({ repository, service, intervalMs: 100, onError: (...args) => errors.push(args) });
  t.after(() => worker.stop()); worker.start(); await until(() => errors.length === 2); await worker.stop();
  assert.deepEqual(errors.map(([, item]) => [item.cause, item.stage, item.count]), [
    ["PG5_STATUS_SERVICE_MISMATCH", "provider_status", 1],
    ["PG5_EVIDENCE_MISMATCH", "apply_verified_status", 1],
  ]);
  assert.ok(!JSON.stringify(errors).includes("private response"));
});


test("worker separates provider HTTP and network diagnostics without leaking raw fields",async t=>{
  const errors=[];
  const repository={async listProviderSettlementJobs(kind){return kind==="release"?[]:[{id:"1",userId:"1",requestId:"one"},{id:"2",userId:"1",requestId:"two"}];}};
  const service={async refresh(row){throw Object.assign(new Error("private"),{
    code:"PG5_RECONCILIATION_REQUIRED",verificationCause:"PG1_PROVIDER_OUTCOME_UNKNOWN",verificationStage:"provider_status",
    verificationDiagnostic:row.requestId==="one"?{reason:"IP_RESTRICTION",httpStatus:403,providerStatus:"ERR",message:"secret"}:{reason:"TIMEOUT",httpStatus:"secret",providerStatus:"secret"}
  });}};
  const worker=createPayinSettlementWorker({repository,service,intervalMs:100,onError:(...args)=>errors.push(args)});
  t.after(()=>worker.stop());worker.start();await until(()=>errors.length===2);await worker.stop();
  assert.deepEqual(errors.map(([,v])=>[v.reason,v.httpStatus,v.providerStatus,v.count]),[["IP_RESTRICTION",403,"ERR",1],["TIMEOUT",undefined,undefined,1]]);
  assert.ok(!JSON.stringify(errors).includes("secret"));
});

test("worker reports release lookup and wallet posting stages without raw database data", async t => {
  const logs = [];
  let queries = 0;
  const repository = {
    async listProviderSettlementJobs(kind) {
      if (kind !== "release") return [];
      if (++queries === 1) throw Object.assign(Error("private query parameters"), { code: "ER_LOCK_DEADLOCK" });
      return [{ id: "2", requestId: "fixture-release-2" }];
    },
    async releaseProviderT1() {
      throw pg5Failure(Object.assign(Error("private wallet parameters"), { code: "ER_SIGNAL_EXCEPTION" }), "wallet_posting");
    },
  };
  const worker = createPayinSettlementWorker({ repository, service: { async refresh() {} }, intervalMs: 20, onError: (_label, fields) => logs.push(fields) });
  t.after(() => worker.stop()); worker.start(); await until(() => logs.length >= 2); await worker.stop();
  assert.deepEqual(logs.slice(0, 2).map(({ stage, code }) => ({ stage, code })), [
    { stage: "job_query", code: "ER_LOCK_DEADLOCK" }, { stage: "wallet_posting", code: "ER_SIGNAL_EXCEPTION" },
  ]);
  assert.ok(!JSON.stringify(logs).includes("private"));
});

test("unresolved not-found orders back off without stopping healthy verification or release", async t => {
  let clock = 0, sweeps = 0, missing = 0, healthy = 0, releases = 0;
  const repository = {
    async listProviderSettlementJobs(kind) {
      if (kind === "release") return [{ id: "9", requestId: "due" }];
      sweeps++;
      return [{ id: "1", userId: "1", requestId: "missing" }, { id: "2", userId: "2", requestId: "healthy" }];
    },
    async releaseProviderT1() { releases++; },
  };
  const service = { async refresh(row) {
    if (row.requestId === "missing") { missing++; return { providerLookup: "NOT_FOUND" }; }
    healthy++;
  } };
  const worker = createPayinSettlementWorker({ repository, service, intervalMs: 20, retryDelayMs: 100, now: () => clock });
  t.after(() => worker.stop()); worker.start();
  await until(() => sweeps >= 3 && healthy >= 3);
  assert.equal(missing, 1); assert.ok(releases >= 3);
  clock = 100;
  await until(() => missing === 2);
  clock = 299;
  const before = sweeps;
  await until(() => sweeps >= before + 2);
  assert.equal(missing, 2);
  clock = 300;
  await until(() => missing === 3);
  await worker.stop();
});


test("missing provider verification configuration skips verification queries but not due release", async t => {
  let allowed = false, releases = 0, queries = 0, checks = 0;
  const repository = {
    async listProviderSettlementJobs(kind) {
      if (kind === "release") return [{ id: "1", requestId: "due" }];
      queries++;
      return [{ id: "2", userId: "1", requestId: "pending" }];
    },
    async releaseProviderT1() { releases++; },
  };
  const worker = createPayinSettlementWorker({ repository, service: { async refresh() { checks++; } }, intervalMs: 20, canVerify: () => allowed });
  t.after(() => worker.stop()); worker.start();
  await until(() => releases >= 3);
  assert.equal(queries, 0); assert.equal(checks, 0);
  allowed = true;
  await until(() => checks >= 1); await worker.stop();
  assert.ok(queries >= 1);
});

test("ordinary pending orders wait before another background check while other jobs continue", async t => {
  let clock = 0, releases = 0, sweeps = 0, pending = 0, other = 0;
  const repository = {
    async listProviderSettlementJobs(kind) {
      if (kind === "release") return [{ id: "9", requestId: "due" }];
      sweeps++;
      return [{ id: "1", userId: "1", requestId: "pending" }, { id: "2", userId: "2", requestId: "other" }];
    },
    async releaseProviderT1() { releases++; },
  };
  const service = { async refresh(row) {
    if (row.requestId === "pending") { pending++; return { status: "PENDING" }; }
    other++; return { status: "SUCCESS" };
  } };
  const worker = createPayinSettlementWorker({ repository, service, intervalMs: 20, pendingDelayMs: 60, now: () => clock });
  t.after(() => worker.stop()); worker.start();
  await until(() => sweeps >= 3 && other >= 3);
  assert.equal(pending, 1); assert.ok(releases >= 3);
  clock = 59;
  const before = sweeps;
  await until(() => sweeps >= before + 2);
  assert.equal(pending, 1);
  clock = 60;
  await until(() => pending === 2); await worker.stop();
});
