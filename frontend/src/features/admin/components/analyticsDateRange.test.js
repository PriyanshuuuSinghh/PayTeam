import assert from "node:assert/strict";
import test from "node:test";
import { analyticsRangeError, analyticsToday, formatAnalyticsPeriod } from "./analyticsDateRange.js";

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
