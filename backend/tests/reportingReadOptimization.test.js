import test from "node:test";
import assert from "node:assert/strict";
import { withReportingSnapshot } from "../src/modules/admin/reporting/readSnapshot.js";
import { getAnalyticsIntelligence } from "../src/modules/admin/analytics/intelligence.service.js";
import { getUnresolvedAddMoneyRequests } from "../src/modules/admin/analytics/analytics.service.js";
import { summarizePayments } from "../src/modules/admin/analytics/intelligence/payments.js";
import pool from "../src/config/db.js";

const now = Date.parse("2026-12-21T06:30:00Z") / 1000;

test("multi-query reports share a read-only repeatable snapshot, never the pool", async () => {
  const calls = [];
  const connection = {
    query: async sql => calls.push(sql),
    execute: async sql => { calls.push("read"); return [[]]; },
    commit: async () => calls.push("commit"),
    rollback: async () => calls.push("rollback"),
    release: () => calls.push("release"),
    destroy: () => calls.push("destroy"),
  };
  const db = { getConnection: async () => connection, execute: () => assert.fail("pool read") };
  await getAnalyticsIntelligence({ view:"overview" }, {db,now});
  assert.deepEqual(calls, ["SET TRANSACTION ISOLATION LEVEL REPEATABLE READ","START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY","read","read","commit","release"]);
  calls.length = 0;
  await assert.rejects(withReportingSnapshot(db, async () => {throw new Error("failed read");}), /failed read/);
  assert.deepEqual(calls.slice(-2), ["rollback","destroy"]);
});

test("Overview compact projection skips funnel scans, Rewards skips customer leaderboard; legacy full reads remain available", async () => {
  const sql = [];
  const db = { execute: async (query, params) => {
    sql.push(query);
    assert.equal((query.match(/\?/g)||[]).length,params.length);
    return query.startsWith("WITH credits") ? [[{kind:"total",coins:"0",customers:0,transactions:0}]] : [[]];
  }};
  const table = await getAnalyticsIntelligence({view:"overview",gatewayTableOnly:"1"},{db,now});
  assert.equal(table.paymentDetails.gatewayTableOnly,true);
  assert.equal(table.paymentDetails.funnel,undefined);
  assert.doesNotMatch(sql[1], /ADD_MONEY_SETTLEMENT|new_state = 'SUCCESS'/);
  const full = await getAnalyticsIntelligence({view:"transactions"},{db,now});
  assert.equal(full.paymentDetails.funnel.length,4);
  assert.match(sql[3], /ADD_MONEY_SETTLEMENT/);
  await getAnalyticsIntelligence({view:"rewards",omitTopEarners:"1"},{db,now});
  assert.doesNotMatch(sql[4],/top_customers/);
  await getAnalyticsIntelligence({view:"rewards"},{db,now});
  assert.match(sql[5],/top_customers/);
  await assert.rejects(getAnalyticsIntelligence({view:"transactions",gatewayTableOnly:"1"},{db,now}));
  await assert.rejects(getAnalyticsIntelligence({view:"growth",omitTopEarners:"1"},{db,now}));
  assert.equal(sql.length,6);
});

test("PG5 unresolved drilldown includes flagged terminal outcomes", async t => {
  const execute=t.mock.method(pool,"execute",async (sql)=> {
    assert.match(sql,/status IN \('INITIATED', 'PENDING'\) OR reconciliation_required = 1/);
    return [[{request_id:"flagged",status:"SUCCESS",reconciliation_required:1,initiated_epoch:now-60}]];
  });
  const data=await getUnresolvedAddMoneyRequests({startDate:"2026-12-21",endDate:"2026-12-21",asOf:new Date(now*1000).toISOString()},{now});
  assert.equal(data.requests[0].reconciliationRequired,true);
  assert.equal(data.requests[0].status,"SUCCESS");
  assert.equal(execute.mock.callCount(),1);
});

test("compact gateway view reports failed, flagged and successful counts without invented funnel data", () => {
  const report=summarizePayments([{gateway:"SILVER_PG_5",attempts:5,successful:2,failed:1,reversed:1,unresolved:1,flagged:1,latencyCount:4,medianSeconds:1.25,principal:"9007199254740999"}],"SILVER_PG_5",true);
  assert.equal(report.successRate,50);
  assert.equal(report.gateways[0].successfulPrincipalPaise,"9007199254740999");
  assert.equal(report.gateways[0].flagged,1);
  assert.equal(report.gateways[0].medianSeconds,1.25);
  assert.equal(report.gateways[0].credited,undefined);
  assert.equal(report.failures,undefined);
});
