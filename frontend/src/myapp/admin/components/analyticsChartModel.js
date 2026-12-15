import { count } from "../../../components/workspace/format.js";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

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
  return Array.from({ length: 4 }, (_, index) =>
    Math.round((index * (length - 1)) / 3),
  );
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

export function volumeDelta(current, baseline) {
  if (baseline == null)
    return { tone: "neutral", text: "Yesterday’s comparison is unavailable" };
  const previous = toPaise(baseline);
  if (previous <= 0n)
    return {
      tone: "neutral",
      text: "No successful volume in yesterday’s matched period",
    };
  const difference = toPaise(current) - previous;
  const absolute = difference < 0n ? -difference : difference;
  const tenths = (absolute * 1000n + previous / 2n) / previous;
  const tone = difference === 0n ? "neutral" : difference < 0n ? "down" : "up";
  const mark = tone === "up" ? "↑ " : tone === "down" ? "↓ " : "";
  const percentage =
    tenths === 0n && difference !== 0n
      ? "<0.1%"
      : `${tenths / 10n}.${tenths % 10n}%`;
  return {
    tone,
    text: difference === 0n ? "No change" : `${mark}${percentage}`,
    comparable: true,
  };
}

export function buildVolumeBars(
  series,
  { width, height, top, bottom, ceiling },
) {
  const slot = width / Math.max(1, series.length);
  const plotHeight = height - top - bottom;
  const baseline = top + plotHeight;
  return {
    baseline,
    plotHeight,
    bars: series.map((bucket, index) => {
      const barHeight =
        ratio(toPaise(bucket.successfulVolumePaise), ceiling) * plotHeight;
      return {
        x: index * slot + slot * 0.16,
        y: baseline - barHeight,
        width: slot * 0.68,
        height: barHeight,
      };
    }),
  };
}

function ratio(value, max) {
  if (max <= 0n) return 0;
  // Scale before converting to Number so very large paise values stay stable.
  return Number((value * 1_000_000n) / max) / 1_000_000;
}
