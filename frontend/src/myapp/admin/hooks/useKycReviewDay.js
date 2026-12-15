import { useEffect, useState } from "react";

const dayMs = 24 * 60 * 60 * 1000;
const kolkataOffsetMs = 5.5 * 60 * 60 * 1000; // Asia/Kolkata is UTC+05:30 year-round.

export function getKycReviewDay(now = Date.now()) {
  const start =
    Math.floor((now + kolkataOffsetMs) / dayMs) * dayMs - kolkataOffsetMs;
  return { start, end: start + dayMs };
}

// The server still owns the decision window. This key partitions “today” reads
// so crossing midnight also retires ungated requests that started yesterday.
export function useKycReviewDay() {
  const [day, setDay] = useState(() => getKycReviewDay().start);

  useEffect(() => {
    let timer;
    function checkDay() {
      clearTimeout(timer);
      const now = Date.now();
      const { start, end } = getKycReviewDay(now);
      setDay(start);
      timer = setTimeout(checkDay, Math.min(end - now, 30_000));
    }
    checkDay();
    window.addEventListener("pageshow", checkDay);
    window.addEventListener("focus", checkDay);
    document.addEventListener("visibilitychange", checkDay);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", checkDay);
      window.removeEventListener("focus", checkDay);
      document.removeEventListener("visibilitychange", checkDay);
    };
  }, []);

  return day;
}
