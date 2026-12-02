import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOutcomeGeometry,
  buildVolumeGeometry,
  chartTickIndices,
  formatDayLabel,
  formatInrPaise,
  maxVolumePaise,
} from "./analyticsChartModel.js";

const day = (date, {
  requestCount = 0, successfulCount = 0, failedCount = 0, reversedCount = 0,
  unresolvedCount = 0, successfulVolumePaise = "0",
} = {}) => ({
  date, requestCount, successfulCount, failedCount, reversedCount, unresolvedCount, successfulVolumePaise,
});

test("formats principal exactly with Indian digit grouping", () => {
  assert.equal(formatInrPaise("0"), "₹0");
  assert.equal(formatInrPaise("123456700"), "₹12,34,567");
  assert.equal(formatInrPaise("100000000000"), "₹1,00,00,00,000");
  assert.equal(formatInrPaise("123456705"), "₹12,34,567.05");
});

test("ticks span the full range without overcrowding a 31-day chart", () => {
  assert.deepEqual(chartTickIndices(1), [0]);
  assert.deepEqual(chartTickIndices(31), [0, 10, 20, 30]);
});

test("labels a bucket with its day and month", () => {
  assert.equal(formatDayLabel("2026-11-21"), "21 Nov");
  assert.equal(formatDayLabel("2026-01-01"), "1 Jan");
});

test("volume geometry puts the period peak at the top and zero on the baseline", () => {
  const series = [
    day("2026-11-21", { successfulVolumePaise: "0" }),
    day("2026-11-22", { successfulVolumePaise: "1000000" }),
    day("2026-11-23", { successfulVolumePaise: "500000" }),
  ];
  const geometry = buildVolumeGeometry(series, { width: 600, height: 160, top: 10, bottom: 20 });

  assert.equal(maxVolumePaise(series), 1000000n);
  assert.equal(geometry.max, 1000000n);
  assert.equal(geometry.points[0].y, geometry.baseline);
  assert.equal(geometry.points[1].y, 10);
  assert.ok(geometry.points[2].y > geometry.points[1].y);
  assert.ok(geometry.points[2].y < geometry.baseline);
  assert.match(geometry.line, /^M /);
  assert.match(geometry.area, / Z$/);
});

test("an all-zero volume period stays flat on the baseline", () => {
  const geometry = buildVolumeGeometry([
    day("2026-11-21"),
    day("2026-11-22"),
  ], { height: 160, top: 10, bottom: 20 });

  assert.equal(geometry.max, 0n);
  for (const point of geometry.points) assert.equal(point.y, geometry.baseline);
});

test("outcome bars stack successful, failed-or-reversed and unresolved without overlap", () => {
  const series = [
    day("2026-11-21", {
      requestCount: 5, successfulCount: 2, failedCount: 1, reversedCount: 1, unresolvedCount: 1,
    }),
    day("2026-11-22"),
  ];
  const geometry = buildOutcomeGeometry(series, { height: 160, top: 10, bottom: 20 });

  assert.equal(geometry.peak, 5);
  assert.equal(geometry.scaleMax, 5);
  const [busy, empty] = geometry.bars;
  assert.equal(empty.rects.length, 0);
  assert.deepEqual(busy.rects.map((rect) => rect.key), ["successful", "failed", "unresolved"]);
  assert.equal(busy.rects.reduce((sum, rect) => sum + rect.value, 0), busy.total);

  // Each segment sits directly above the previous one, bottom-up.
  let cursor = geometry.baseline;
  for (const rect of busy.rects) {
    assert.ok(Math.abs(rect.y + rect.height - cursor) < 1e-9);
    cursor = rect.y;
  }
  assert.ok(Math.abs(cursor - (geometry.baseline - geometry.plotHeight)) < 1e-9);
});
