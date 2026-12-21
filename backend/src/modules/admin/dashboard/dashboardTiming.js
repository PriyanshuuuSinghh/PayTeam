import { performance } from "node:perf_hooks";

// Only successful authorization exposes timings. No session, identity,
// database host or financial data is part of the header.
export function createDashboardTiming(now = () => performance.now()) {
  const started = now();
  let summaryStarted;
  let summaryFinished = false;
  return {
    authorized(res) {
      const at = now();
      summaryStarted = at;
      res.append("Server-Timing", `dashboard_auth;dur=${Math.max(0, at - started).toFixed(1)}`);
    },
    summaryFinished(res) {
      if (summaryStarted === undefined || summaryFinished) return;
      summaryFinished = true;
      res.append("Server-Timing", `dashboard_summary;dur=${Math.max(0, now() - summaryStarted).toFixed(1)}`);
    },
  };
}
