import assert from "node:assert/strict";
import { test } from "node:test";
import { createDashboardTiming } from "../src/modules/admin/dashboard/dashboardTiming.js";

test("dashboard authorization and summary report independent timings only once", () => {
  let clock = 0;
  const headers = [];
  const res = { append: (...args) => headers.push(args) };
  const timing = createDashboardTiming(() => clock);
  clock = 125.23;
  timing.authorized(res);
  clock = 399.23;
  timing.summaryFinished(res);
  timing.summaryFinished(res);
  assert.deepEqual(headers, [
    ["Server-Timing", "dashboard_auth;dur=125.2"],
    ["Server-Timing", "dashboard_summary;dur=274.0"],
  ]);
});

test("no summary timing is emitted if authorization did not complete", () => {
  const timing = createDashboardTiming(() => 0);
  timing.summaryFinished({ append: () => assert.fail("unexpected timing") });
});
