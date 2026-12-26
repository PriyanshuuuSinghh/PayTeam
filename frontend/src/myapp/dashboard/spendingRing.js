// One revolution is represented as percentages. The rendered arcs have
// explicit start/end points, without a repeating SVG stroke pattern.
export const SPENDING_RING_DURATION_MS = 950;
export const SPENDING_RING_DELAY_MS = 160;

export function spendingRingSegments(values) {
  if (!Array.isArray(values) || values.some(value => !Number.isFinite(value) || value < 0)) return [];
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(total) || total <= 0) return [];

  const positives = values.filter(value => value > 0).length;
  const lastPositive = values.findLastIndex(value => value > 0);
  let cursor = 0;
  return values.map((value, index) => {
    const start = cursor;
    const end = index === lastPositive ? 100 : Math.min(100, start + (value / total) * 100);
    const share = end - start;
    cursor = end;
    const gap = positives > 1 ? Math.min(0.35, share * 0.12) : 0;
    const length = share - gap;
    const offset = start + gap / 2;
    return { length, rest: 100 - length, offset: offset === 0 ? 0 : -offset };
  });
}

export function easeSpendingRing(progress) {
  const t = Math.max(0, Math.min(1, progress));
  return t * t * (3 - 2 * t);
}

export function interpolateSpendingSegments(from, to, progress) {
  const t = Math.max(0, Math.min(1, progress));
  return to.map((segment, index) => {
    const start = from[index] ?? segment;
    const length = start.length + (segment.length - start.length) * t;
    const offset = start.offset + (segment.offset - start.offset) * t;
    return { length, rest: 100 - length, offset };
  });
}

// A reveal is a clock position measured clockwise from 12 o'clock. A segment
// is clipped at that position, never extended into the next category.
export function visibleSpendingSegments(segments, progress = 1) {
  const cutoff = Math.max(0, Math.min(1, progress)) * 100;
  return segments.map(segment => ({
    start: -segment.offset || 0,
    end: Math.min(-segment.offset + segment.length, cutoff),
  })).map(({ start, end }) => ({ start, end: Math.max(start, end) }));
}

const point = percent => {
  const angle = percent * Math.PI / 50 - Math.PI / 2;
  return [100 + 82 * Math.cos(angle), 100 + 82 * Math.sin(angle)]
    .map(value => Number(value.toFixed(7))).join(" ");
};

// SVG arc commands always travel clockwise and stop at the actual endpoint.
// A complete circle needs two half-circle commands because coincident SVG
// arc endpoints cannot represent an entire revolution.
export function spendingArcPath(start, end) {
  if (!(end > start)) return undefined;
  if (end - start >= 100) {
    return `M ${point(start)} A 82 82 0 0 1 ${point(start + 50)} A 82 82 0 0 1 ${point(end)}`;
  }
  return `M ${point(start)} A 82 82 0 ${end - start > 50 ? 1 : 0} 1 ${point(end)}`;
}
