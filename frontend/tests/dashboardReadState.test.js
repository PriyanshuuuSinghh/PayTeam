import assert from "node:assert/strict";
import test from "node:test";
import { createLatestRead } from "../src/hooks/latestRead.js";
import { dashboardErrorMessage } from "../src/myapp/admin/components/dashboardReadState.js";

test("dashboard duplicate refreshes share the active read instead of aborting it", async () => {
  const reader = createLatestRead();
  let resolve, calls = 0;
  const commits = [];
  const load = signal => {
    assert.equal(signal.aborted, false);
    calls++;
    return new Promise(done => { resolve = done; });
  };
  const first = reader.run(load, value => commits.push(value), { replace: false });
  const duplicate = reader.run(load, value => commits.push(value), { replace: false });
  assert.equal(first, duplicate);
  await Promise.resolve();
  assert.equal(calls, 1);
  resolve("fresh");
  assert.deepEqual(await first, { data: "fresh" });
  assert.deepEqual(commits, [{ data: "fresh" }]);
  assert.deepEqual(await reader.run(async () => "next", value => commits.push(value), { replace: false }), { data: "next" });
});

test("dashboard errors distinguish timeout, server, contract and access failure without raw details", () => {
  assert.match(dashboardErrorMessage({ code: "ECONNABORTED" }), /timed out/);
  assert.match(dashboardErrorMessage({ response: { status: 503, data: "private database error" } }), /server could not/);
  assert.match(dashboardErrorMessage({ message: "Invalid dashboard summary response" }), /could not be verified/);
  assert.match(dashboardErrorMessage({ response: { status: 403 } }), /access was denied/);
  assert.match(dashboardErrorMessage({ code: "ERR_NETWORK" }), /could not be reached/);
  assert.equal(dashboardErrorMessage(new Error("private database error")), "Could not refresh dashboard.");
});
