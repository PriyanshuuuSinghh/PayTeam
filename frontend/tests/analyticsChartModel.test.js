import assert from "node:assert/strict";
import test from "node:test";
import {
  buildVolumeBars,
  chartTickIndices,
  formatDayLabel,
  formatInrPaise,
  maxVolumePaise,
  volumeDelta,
} from "../src/myapp/admin/components/analyticsChartModel.js";

const day = (
  date,
  {
    requestCount = 0,
    successfulCount = 0,
    failedCount = 0,
    reversedCount = 0,
    unresolvedCount = 0,
    successfulVolumePaise = "0",
  } = {},
) => ({
  date,
  requestCount,
  successfulCount,
  failedCount,
  reversedCount,
  unresolvedCount,
  successfulVolumePaise,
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
  const geometry = buildVolumeBars(series, {
    width: 600,
    height: 160,
    top: 10,
    bottom: 20,
    ceiling: 1000000n,
  });

  assert.equal(maxVolumePaise(series), 1000000n);
  assert.equal(geometry.bars[0].y, geometry.baseline);
  assert.equal(geometry.bars[1].y, 10);
  assert.equal(geometry.bars[2].height, geometry.bars[1].height / 2);
  assert.ok(geometry.bars[1].x + geometry.bars[1].width < geometry.bars[2].x);
});

test("an all-zero volume period stays flat on the baseline", () => {
  const geometry = buildVolumeBars([day("2026-11-21"), day("2026-11-22")], {
    width: 600,
    height: 160,
    top: 10,
    bottom: 20,
    ceiling: 4n,
  });

  for (const bar of geometry.bars) assert.equal(bar.y, geometry.baseline);
});

test("compares integer paise and displays positive, negative, flat, and unavailable comparisons", () => {
  assert.deepEqual(volumeDelta("8425000", "7502226"), {
    text: "↑ 12.3%",
    tone: "up",
    comparable: true,
  });
  assert.deepEqual(volumeDelta("7502226", "8425000"), {
    text: "↓ 11.0%",
    tone: "down",
    comparable: true,
  });
  assert.deepEqual(volumeDelta("8425000", "8425000"), {
    text: "No change",
    tone: "neutral",
    comparable: true,
  });
  assert.equal(volumeDelta("1", "0").tone, "neutral");
  assert.equal(volumeDelta("1", null).tone, "neutral");
  assert.equal(
    volumeDelta("9007199254740994", "9007199254740993").text,
    "↑ <0.1%",
  );
});
