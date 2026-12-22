import ApiError from "../../../../utils/ApiError.js";
import { getAnalyticsWindow, istDayIndex, dateFromDayIndex } from "../analytics.service.js";

export const DAY = 86400;
export const OFFSET = 19800;
export const HOUR = 3600;
export const VIEWS = ["overview", "payments", "customers", "financials", "explore", "rewards"];
export const sqlTime = (epoch) => new Date(Math.floor(epoch * 1000)).toISOString().slice(0, 23).replace("T", " ");
export const isoTime = (epoch) => new Date(Math.floor(epoch * 1000)).toISOString();

export function reportingWindow(query = {}, now = Date.now() / 1000) {
  const allowed = new Set(["view", "startDate", "endDate"]);
  const view = query.view ?? "overview";
  if (!VIEWS.includes(view) || Object.keys(query).some(key => !allowed.has(key))) {
    throw new ApiError(400, "Invalid Analytics view or filter", [], "VALIDATION_ERROR");
  }
  const today = dateFromDayIndex(istDayIndex(now));
  const dates = query.startDate === undefined && query.endDate === undefined
    ? { startDate: today, endDate: today }
    : { startDate: query.startDate, endDate: query.endDate };
  const { start, end, startDate, endDate } = getAnalyticsWindow({ ...dates, now });
  const duration = end - start;
  const cutoff = Math.min(now, end);
  return {
    view, start, end, cutoff, previousStart: start - duration,
    previousCutoff: cutoff - duration, startDate, endDate, now,
    timezone: "Asia/Kolkata",
  };
}
