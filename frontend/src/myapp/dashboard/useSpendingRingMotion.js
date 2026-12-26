import { useEffect, useRef, useState } from "react";
import {
  easeSpendingRing,
  interpolateSpendingSegments,
  SPENDING_RING_DELAY_MS,
  SPENDING_RING_DURATION_MS,
} from "./spendingRing.js";

// A single clock moves from 0 to 1 on the initial reveal. Unchanged data,
// legend selection and subsequent refreshes leave that clock at 1.
export function useSpendingReveal(hasData, reduced) {
  const [progress, setProgress] = useState(reduced ? 1 : 0);
  useEffect(() => {
    if (!hasData || reduced) {
      setProgress(reduced ? 1 : 0);
      return;
    }
    setProgress(0);
    let frame;
    let start;
    const step = time => {
      start ??= time;
      const elapsed = time - start - SPENDING_RING_DELAY_MS;
      const t = Math.max(0, Math.min(1, elapsed / SPENDING_RING_DURATION_MS));
      setProgress(easeSpendingRing(t));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [hasData, reduced]);
  return reduced ? 1 : progress;
}

// A separate short-lived clock moves the boundaries between confirmed
// values. All segments interpolate together, keeping their order intact.
export function useAnimatedSpendingSegments(target, reduced) {
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    const from = current.current;
    if (reduced || !target.length || from.length !== target.length) {
      current.current = target;
      setShown(target);
      return;
    }
    if (target.every((segment, index) =>
      segment.length === from[index].length && segment.offset === from[index].offset)) return;
    let frame;
    let start;
    const step = time => {
      start ??= time;
      const t = Math.min(1, (time - start) / SPENDING_RING_DURATION_MS);
      const next = t === 1 ? target : interpolateSpendingSegments(from, target, easeSpendingRing(t));
      current.current = next;
      setShown(next);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, reduced]);
  return reduced || shown.length !== target.length ? target : shown;
}
