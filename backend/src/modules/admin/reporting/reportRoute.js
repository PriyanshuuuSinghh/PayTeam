import { performance } from "node:perf_hooks";
import ApiResponse from "../../../utils/ApiResponse.js";

export function startReportTiming(_req, res, next) {
  res.locals.reportStarted = performance.now();
  next();
}

// Used after requireActiveAdmin; timing contains durations only.
export function reportRoute(read) {
  return async (req, res, next) => {
    const started = performance.now();
    const auth = Math.max(0, started - (res.locals.reportStarted ?? started));
    try {
      const data = await read(req.query);
      res.append("Server-Timing", `report_auth;dur=${auth.toFixed(1)}, report_read;dur=${(performance.now() - started).toFixed(1)}`);
      res.json(new ApiResponse(200, data));
    } catch (error) {
      next(error);
    }
  };
}
