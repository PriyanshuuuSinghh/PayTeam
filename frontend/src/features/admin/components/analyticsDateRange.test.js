import assert from "node:assert/strict";
import test from "node:test";
import { analyticsRangeError, analyticsToday, formatAnalyticsPeriod } from "./analyticsDateRange.js";
import { buildAnalyticsSample } from "./analyticsSample.js";

test("the date control validates inclusive IST calendar dates", () => {
  const today = analyticsToday(new Date("2026-11-26T18:30:00Z"));
  assert.equal(today, "2026-11-27");
  assert.equal(analyticsRangeError({ startDate: today, endDate: today }, today), "");
  assert.equal(analyticsRangeError({ startDate: "2026-10-28", endDate: today }, today), "");
  assert.match(analyticsRangeError({ startDate: "2026-10-27", endDate: today }, today), /31 days/);
  assert.match(analyticsRangeError({ startDate: today, endDate: "" }, today), /both/);
  assert.match(analyticsRangeError({ startDate: "2026-02-30", endDate: today }, today), /valid/);
  assert.match(analyticsRangeError({ startDate: today, endDate: "2026-11-26" }, today), /on or before/);
  assert.match(analyticsRangeError({ startDate: today, endDate: "2026-11-28" }, today), /after today/);
});

test("the compact date trigger keeps both calendar years when a range crosses New Year", () => {
  assert.equal(formatAnalyticsPeriod({startDate: "2026-11-25", endDate: "2026-12-01"}), "25 Nov – 1 Dec 2026");
  assert.equal(formatAnalyticsPeriod({startDate: "2026-12-31", endDate: "2027-01-01"}), "31 Dec 2026 – 1 Jan 2027");
  assert.equal(formatAnalyticsPeriod({startDate: "2026-11-25", endDate: "2026-11-25"}), "25 Nov 2026");
});

test("sample figures use the fixed mockup period and reconcile across its chart dates", () => {
  const sample = buildAnalyticsSample();
  assert.equal(formatAnalyticsPeriod(sample.window), "25 Nov – 1 Dec 2026");
  assert.equal(sample.window.timezone, "Asia/Kolkata");
  assert.deepEqual(sample.daily.map(({ date }) => date), [
    "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01",
  ]);
  assert.equal(sample.daily.reduce((total, day) => total + day.requestCount, 0), 2627);
  assert.equal(sample.daily.reduce((total, day) => total + day.failedCount, 0), 107);
  assert.equal(sample.totals.topUpRequests, 2627);
  assert.equal(sample.totals.successfulRequests, 2479);
  assert.equal(sample.totals.unresolvedRequests, 41);
  assert.equal(sample.totals.successfulVolumePaise, "139200000");
  assert.equal(sample.totals.successRate.toFixed(1), "94.4");
});
