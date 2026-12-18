import assert from "node:assert/strict";
import test from "node:test";
import {
  analyticsRangeError,
  analyticsToday,
  formatAnalyticsPeriod,
  formatToday,
  readAnalyticsRange,
  unresolvedFilters,
} from "../src/myapp/admin/components/analyticsDateRange.js";
import { buildAnalyticsSample } from "../src/myapp/admin/components/analyticsSample.js";

test("the date control validates inclusive IST calendar dates", () => {
  const today = analyticsToday(new Date("2026-11-26T18:30:00Z"));
  assert.equal(today, "2026-11-27");
  assert.equal(
    analyticsRangeError({ startDate: today, endDate: today }, today),
    "",
  );
  assert.equal(
    analyticsRangeError({ startDate: "2026-10-28", endDate: today }, today),
    "",
  );
  assert.match(
    analyticsRangeError({ startDate: "2026-10-27", endDate: today }, today),
    /31 days/,
  );
  assert.match(
    analyticsRangeError({ startDate: today, endDate: "" }, today),
    /both/,
  );
  assert.match(
    analyticsRangeError({ startDate: "2026-02-30", endDate: today }, today),
    /valid/,
  );
  assert.match(
    analyticsRangeError({ startDate: today, endDate: "2026-11-26" }, today),
    /on or before/,
  );
  assert.match(
    analyticsRangeError({ startDate: today, endDate: "2026-11-28" }, today),
    /after today/,
  );
});

test("the compact date trigger keeps both calendar years when a range crosses New Year", () => {
  assert.equal(
    formatAnalyticsPeriod({ startDate: "2026-11-25", endDate: "2026-12-01" }),
    "25 Nov – 1 Dec 2026",
  );
  assert.equal(
    formatAnalyticsPeriod({ startDate: "2026-12-31", endDate: "2027-01-01" }),
    "31 Dec 2026 – 1 Jan 2027",
  );
  assert.equal(
    formatAnalyticsPeriod({ startDate: "2026-11-25", endDate: "2026-11-25" }),
    "25 Nov 2026",
  );
});

test("Today changes at midnight IST while explicit dates survive refresh and rollover", () => {
  const before = analyticsToday(new Date("2026-12-04T18:29:59.999Z"));
  const after = analyticsToday(new Date("2026-12-04T18:30:00Z"));
  assert.equal(formatToday(before), "Today · 4 Dec · IST");
  assert.equal(formatToday(after), "Today · 5 Dec · IST");
  const range = { startDate: "2026-12-01", endDate: "2026-12-04" };
  const url = new URLSearchParams(range).toString();
  assert.deepEqual(readAnalyticsRange(new URLSearchParams(url), before), range);
  assert.deepEqual(readAnalyticsRange(new URLSearchParams(url), after), range);
  assert.equal(readAnalyticsRange(new URLSearchParams(), after), undefined);
});

test("Today sample reconciles its IST chart, outcome totals, unresolved list, and gateway row", () => {
  const sample = buildAnalyticsSample(undefined, "2026-12-04");
  assert.equal(sample.window.timezone, "Asia/Kolkata");
  assert.equal(sample.asOf, "2026-12-04T08:45:00.000Z");
  assert.equal(sample.hourly.at(-1).hour, 14);
  const { totals } = sample;
  assert.deepEqual(totals, {
    topUpRequests: 120,
    successfulRequests: 96,
    failedRequests: 12,
    reversedRequests: 3,
    unresolvedRequests: 9,
    successRate: 80,
    successfulVolumePaise: "8425000",
  });
  assert.equal(
    sample.hourly.reduce((sum, bucket) => sum + bucket.requestCount, 0),
    totals.topUpRequests,
  );
  assert.equal(
    sample.hourly.reduce(
      (sum, bucket) => sum + BigInt(bucket.successfulVolumePaise),
      0n,
    ),
    8425000n,
  );
  assert.equal(
    sample.hourly.reduce((sum, bucket) => sum + bucket.reversedCount, 0),
    totals.reversedRequests,
  );
  assert.equal(sample.sampleRequests.length, totals.unresolvedRequests);
  assert.ok(
    sample.sampleRequests.every((item) => item.initiatedAt < sample.asOf),
  );
  assert.equal(
    Date.parse(sample.asOf) - Date.parse(sample.oldestUnresolvedAt),
    47 * 60_000,
  );
  assert.deepEqual(sample.gatewayPerformance[0].totals, totals);
});

test("custom sample dates drive each section and carry through to unresolved pagination", () => {
  const range = { startDate: "2026-12-02", endDate: "2026-12-04" };
  const sample = buildAnalyticsSample(range, "2026-12-04");
  assert.equal(sample.hourly, undefined);
  assert.equal(sample.comparison, undefined);
  assert.deepEqual(
    sample.daily.map((day) => day.date),
    ["2026-12-02", "2026-12-03", "2026-12-04"],
  );
  const { totals } = sample;
  assert.equal(
    totals.topUpRequests,
    totals.successfulRequests +
      totals.failedRequests +
      totals.reversedRequests +
      totals.unresolvedRequests,
  );
  assert.equal(
    sample.daily
      .reduce((sum, bucket) => sum + BigInt(bucket.successfulVolumePaise), 0n)
      .toString(),
    totals.successfulVolumePaise,
  );
  assert.equal(sample.sampleRequests.length, totals.unresolvedRequests);
  assert.deepEqual(sample.gatewayPerformance[0].totals, totals);
  assert.deepEqual(unresolvedFilters(sample, 2), {
    ...range,
    asOf: sample.asOf,
    page: 2,
  });
});
