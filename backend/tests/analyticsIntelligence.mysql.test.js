import assert from "node:assert/strict";
import test from "node:test";
import { ANALYTICS_GATEWAYS } from "../src/modules/admin/analytics/intelligence/gatewayScope.js";
import { getDashboardActivity } from "../src/modules/admin/dashboard/dashboardActivity.service.js";
import { getAnalyticsIntelligence } from "../src/modules/admin/analytics/intelligence.service.js";

// Run against the operator's configured MySQL database only when explicitly
// requested. No fixtures, migrations, payment requests or writes are performed.
test("Analytics views execute against configured MySQL", {
  skip: process.env.PAYTEAM_ANALYTICS_MYSQL_TEST !== "1",
}, async (t) => {
  const { default: pool } = await import("../src/config/db.js");
  t.after(() => pool.end());
  const [zones] = await pool.query("SELECT @@session.time_zone AS sessionZone, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS offsetSeconds");
  t.diagnostic("MySQL session time zone: " + zones[0].sessionZone + " (UTC offset " + zones[0].offsetSeconds + " seconds)");
  assert.equal(Number(zones[0].offsetSeconds),0,"Verify UTC session time zone before deploying reporting");
  const now = Date.now() / 1000;
  const table=await getAnalyticsIntelligence({view:"overview",gatewayTableOnly:"1"},{now,db:pool});
  assert.equal(table.paymentDetails.gatewayTableOnly,true);
  assert.equal(table.paymentDetails.funnel,undefined);
  for (const g of table.paymentDetails.gateways) {
    const metric=table.gateways.find(row=>row.name===g.name).current;
    assert.equal(g.attempts,metric.attempts);
    assert.equal(g.successfulPrincipalPaise,metric.successfulPrincipalPaise);
    assert.equal(g.flagged,metric.reconciliationRequired);
  }
  const rewards=await getAnalyticsIntelligence({view:"rewards",omitTopEarners:"1"},{now,db:pool});
  assert.deepEqual(rewards.topEarners,[]);
  for (const view of ["overview", "payments", "customers", "financials", "explore", "rewards", "transactions", "growth", "settlements"]) {
    const start = performance.now();
    const result = await getAnalyticsIntelligence({ view }, { now, db: pool });
    assert.equal(result.view, view);
    assert.equal(result.window.timezone, "Asia/Kolkata");
    t.diagnostic(view + ": " + Math.round(performance.now() - start) + " ms");
    if (result.totals?.current) {
      const m = result.totals.current;
      assert.equal(m.attempts, m.successful + m.failed + m.reversed + m.refunded + m.cancelled + m.unresolved);
    }
    if (view === "growth") {
      const f=result.funnel;
      assert.ok(f.registered >= f.submitted && f.submitted >= f.approved && f.approved >= f.firstPayment);
      assert.equal(result.days.reduce((sum,day)=>sum+day.current,0),f.registered);
    }
    if (view === "settlements") {
      assert.equal(result.daily.reduce((sum,day)=>sum+BigInt(day.amountPaise),0n).toString(),result.postedPrincipalPaise);
    }
    if (view === "overview" || view === "transactions") {
      assert.ok(ANALYTICS_GATEWAYS.every(code=>result.paymentDetails.gateways.some(g=>g.name===code)));
    }
    if (view === "payments") {
      assert.ok(result.funnel.every((step, i) => i === 0 || step.count <= result.funnel[i-1].count));
    }
  }
  for (const gateway of ANALYTICS_GATEWAYS) {
    const scoped=await getAnalyticsIntelligence({view:"overview",gateway},{now,db:pool});
    assert.equal(scoped.gateway,gateway);
    assert.deepEqual(scoped.paymentDetails.gateways.map(g=>g.name),[gateway]);
    assert.deepEqual(scoped.services.map(s=>s.name),["Add Money"]);
  }
  for (const view of ["transactions","settlements"]) {
    const result=await getAnalyticsIntelligence({view,gateway:"SILVER_PG_5"},{now,db:pool});
    assert.equal(result.gateway,"SILVER_PG_5");
    if(view==="transactions")assert.deepEqual(result.paymentDetails.gateways.map(g=>g.name),["SILVER_PG_5"]);
    else assert.equal(result.daily.reduce((n,d)=>n+BigInt(d.amountPaise),0n).toString(),result.postedPrincipalPaise);
  }
  const start = performance.now();
  const dashboard=await getDashboardActivity({}, {now,db:pool});
  assert.equal(dashboard.window.timezone,"Asia/Kolkata");
  assert.equal("wallet" in dashboard,false);
  assert.equal(dashboard.transactions.total,dashboard.transactions.attempts);
  t.diagnostic("dashboard activity: "+Math.round(performance.now()-start)+" ms");
});
