import { count } from "../../../components/workspace/format.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function toPaise(value) {
  try {
    return BigInt(value ?? "0");
  } catch {
    return 0n;
  }
}

// Format integer paise without converting the amount to a floating point value.
export function formatInrPaise(paise) {
  const value = toPaise(paise);
  const remainder = value % 100n;
  return `₹${count.format(value / 100n)}${remainder ? `.${String(remainder).padStart(2, "0")}` : ""}`;
}

export function chartTickIndices(length) {
  if (length <= 4) return Array.from({ length }, (_, index) => index);
  return Array.from({ length: 4 }, (_, index) => Math.round(index * (length - 1) / 3));
}

export function formatDayLabel(dateStr) {
  const [, month, day] = String(dateStr).split("-").map(Number);
  return `${day} ${MONTHS[month - 1] ?? ""}`;
}

export function maxVolumePaise(series) {
  return series.reduce((max, day) => {
    const value = toPaise(day.successfulVolumePaise);
    return value > max ? value : max;
  }, 0n);
}

function ratio(value, max) {
  if (max <= 0n) return 0;
  // Scale before converting to Number so very large paise values stay stable.
  return Number((value * 1_000_000n) / max) / 1_000_000;
}

export function buildVolumeGeometry(series, {
  width = 600, height = 160, top = 12, bottom = 18, left = 8, right = 8, ceiling,
} = {}) {
  const n = series.length;
  const max = maxVolumePaise(series);
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const baseline = top + plotHeight;

  const points = series.map((day, index) => {
    const value = toPaise(day.successfulVolumePaise);
    const x = n <= 1 ? left + plotWidth / 2 : left + (index * plotWidth) / (n - 1);
    const y = baseline - ratio(value, ceiling ?? max) * plotHeight;
    return { date: day.date, value, x, y };
  });

  const line = points.length
    ? points.map((point, index) => `${index ? "L" : "M"} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(" ")
    : "";
  const area = points.length
    ? `${line} L ${points.at(-1).x.toFixed(2)} ${baseline} L ${points[0].x.toFixed(2)} ${baseline} Z`
    : "";

  return { points, line, area, max, baseline, plotHeight };
}

export function buildOutcomeGeometry(series, {
  width = 600, height = 160, top = 12, bottom = 18, left = 8, right = 8, ceiling,
} = {}) {
  const n = series.length;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const baseline = top + plotHeight;
  const peak = Math.max(0, ...series.map((day) => day.requestCount));
  const scaleMax = Math.max(1, ceiling ?? peak);
  const slot = n ? plotWidth / n : plotWidth;
  const barWidth = Math.max(3, slot * 0.58);

  const bars = series.map((day, index) => {
    const x = left + index * slot + (slot - barWidth) / 2;
    const segments = [
      { key: "successful", value: day.successfulCount, color: "#129483" },
      { key: "failed", value: day.failedCount + day.reversedCount, color: "#df8076" },
      { key: "unresolved", value: day.unresolvedCount, color: "#e3b24e" },
    ];

    let cursor = baseline;
    const rects = [];
    for (const segment of segments) {
      if (segment.value <= 0) continue;
      const rectHeight = (segment.value / scaleMax) * plotHeight;
      cursor -= rectHeight;
      rects.push({ ...segment, x, y: cursor, width: barWidth, height: rectHeight });
    }

    return { date: day.date, x, width: barWidth, total: day.requestCount, rects };
  });

  return { bars, peak, scaleMax, slot, barWidth, baseline, plotHeight };
}
