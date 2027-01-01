import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spendingRingSegments, visibleSpendingSegments, spendingArcPath, interpolateSpendingSegments, easeSpendingRing, SPENDING_RING_DURATION_MS, SPENDING_RING_DELAY_MS } from "../src/myapp/dashboard/spendingRing.js";

test("single positive category fills exactly one revolution without a seam", () => {
  const [zero, full, trailing] = spendingRingSegments([0, 800, 0]);
  assert.equal(zero.length, 0);
  assert.deepEqual(full, { length: 100, rest: 0, offset: 0 });
  assert.equal(trailing.length, 0);
});

test("zero and unavailable spending produce a neutral ring", () => {
  for (const values of [null, [], [0, 0, 0], [1, -1, 0], [1, NaN, 0]])
    assert.deepEqual(spendingRingSegments(values), []);
});

test("small but positive categories retain a proportional visible segment", () => {
  const segments = spendingRingSegments([1000, 0.1, 200]);
  assert.ok(segments[1].length > 0);
  assert.ok(segments[1].length < 0.35);
  for (const segment of segments)
    assert.ok(Math.abs(segment.length + segment.rest - 100) < 1e-10);
});

test("all dashes stay inside the intended clockwise interval with no wrapover", () => {
  for (const values of [[50, 30, 20], [0, 2, 1], [5, 0, 2], [2, 3, 0], [0.01, 100000, 0.02]]) {
    const segments = spendingRingSegments(values);
    let end = 0;
    for (const segment of segments) {
      const start = Math.abs(segment.offset);
      assert.ok(start + 1e-10 >= end);
      end = start + segment.length;
      assert.ok(end <= 100 + 1e-10);
    }
    assert.equal(segments.length, values.length);
  }
});

test("the leading arc moves through blue, cyan and purple, in that order, without returning to blue", () => {
  const segments = spendingRingSegments([60, 30, 10]);
  const leadingColors = [];
  for (let frame = 1; frame <= 1000; frame++) {
    const visible = visibleSpendingSegments(segments, frame / 1000);
    const leading = visible.findLastIndex(({ start, end }) => end > start);
    if (leading >= 0 && leadingColors.at(-1) !== leading) leadingColors.push(leading);
  }
  assert.deepEqual(leadingColors, [0, 1, 2]);
  const final = visibleSpendingSegments(segments, 1);
  assert.ok(final[0].end < final[1].start);
  assert.ok(final[1].end < final[2].start);
  assert.ok(final[2].end < 100);
});

test("zero categories are skipped, and a single category is a full circle", () => {
  const leading = values => visibleSpendingSegments(spendingRingSegments(values), 1)
    .flatMap(({ start, end }, index) => end > start ? [index] : []);
  assert.deepEqual(leading([1, 0, 1]), [0, 2]);
  assert.deepEqual(leading([0, 5, 0]), [1]);
  assert.equal(spendingArcPath(0, 0), undefined);
  assert.equal(spendingArcPath(0, 100), "M 100 18 A 82 82 0 0 1 100 182 A 82 82 0 0 1 100 18");
  assert.equal(spendingArcPath(0, 25), "M 100 18 A 82 82 0 0 1 182 100");
  assert.equal(spendingArcPath(75, 100), "M 18 100 A 82 82 0 0 1 100 18");
});

test("refresh interpolation preserves the boundaries over every frame", () => {
  const from = spendingRingSegments([90, 0, 10]);
  const to = spendingRingSegments([0, 50, 50]);
  for (let frame = 0; frame <= 100; frame++) {
    const arcs = visibleSpendingSegments(interpolateSpendingSegments(from, to, easeSpendingRing(frame / 100)), 1);
    assert.ok(arcs.every(({ start, end }) => start >= 0 && end <= 100 && end >= start));
    assert.ok(arcs.every(({ start }, index) => !index || start + 1e-10 >= arcs[index - 1].end));
  }
});

test("the chart uses bounded paths and preserves the relaxed motion timing", () => {
  const chart = readFileSync(new URL("../src/myapp/dashboard/DashboardCharts.jsx", import.meta.url), "utf8");
  const motion = readFileSync(new URL("../src/myapp/dashboard/useSpendingRingMotion.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/components/workspace/customer-dashboard.css", import.meta.url), "utf8");
  const donut = chart.split("function MonthSummaryView")[1];
  assert.match(donut, /d=\{spendingArcPath\(start, end\)\}/);
  assert.doesNotMatch(donut, /strokeDasharray|strokeDashoffset|<mask/);
  assert.equal(SPENDING_RING_DURATION_MS, 950);
  assert.equal(SPENDING_RING_DELAY_MS, 160);
  assert.match(motion, /\[hasData, reduced\]/);
  assert.match(motion, /return reduced \? 1 : progress/);
  assert.match(css, /prefers-reduced-motion: reduce\)\s*\{\s*\.ptg-donut-segment/);
});
