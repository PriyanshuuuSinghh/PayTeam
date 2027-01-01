import assert from "node:assert/strict";
import test from "node:test";
import { combineDashboardReads, retryDashboardRead, isRetryableDashboardError } from "../src/myapp/dashboard/dashboardRead.js";

test("transient GET failure retries once and recovers", async () => {
  let calls = 0, pauses = 0;
  const result = await retryDashboardRead(async () => {
    if (++calls === 1) throw { isAxiosError: true, code: "ECONNABORTED" };
    return "confirmed";
  }, undefined, async () => { pauses++; });
  assert.equal(result, "confirmed");
  assert.equal(calls, 2);
  assert.equal(pauses, 1);
});

test("permanent failure attempts only twice, and authorization/validation errors never retry", async () => {
  let calls = 0;
  const failure = { response: { status: 503 } };
  await assert.rejects(retryDashboardRead(async () => { calls++; throw failure; }, undefined, async () => {}), error => error === failure);
  assert.equal(calls, 2);
  for (const error of [{ response: { status: 401 } }, { response: { status: 403 } }, { response: { status: 429 } }, new Error("invalid payload"), { code: "ERR_CANCELED" }]) {
    calls = 0;
    assert.equal(isRetryableDashboardError(error), false);
    await assert.rejects(retryDashboardRead(async () => { calls++; throw error; }), value => value === error);
    assert.equal(calls, 1);
  }
});

test("abort during backoff does not issue a new request", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(retryDashboardRead(async () => {
    calls++;
    throw { isAxiosError: true, code: "ERR_NETWORK" };
  }, controller.signal, async () => controller.abort()), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("wallet survives pending/failed analytics, never guesses balances", () => {
  const wallet = { data: { balance: "125.00", settlementBalance: "0.00" }, updatedAt: 10 };
  const analytics = { failed: true };
  const result = combineDashboardReads(wallet, analytics);
  assert.equal(result.failed, true);
  assert.equal(result.data.balance, "125.00");
  assert.equal(result.data.transactions, undefined);
  assert.equal(result.updatedAt, 10);
  assert.equal(combineDashboardReads({}, { data: { coinsCredited: "4" } }).data.balance, null);
  assert.equal(combineDashboardReads(wallet, { fetching: true }).fetching, true);
});

test("either authorization denial hides every financial field", () => {
  const denied = { failed: true, error: { response: { status: 403 } } };
  const wallet = { data: { balance: "125.00" }, updatedAt: 10 };
  const metrics = { data: { coinsCredited: "4" }, updatedAt: 20 };
  assert.equal(combineDashboardReads(wallet, denied).data, undefined);
  assert.equal(combineDashboardReads(denied, metrics).data, undefined);
  assert.equal(combineDashboardReads(wallet, metrics).updatedAt, 10);
});
