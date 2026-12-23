import { validGatewayScope } from "./gatewayScope.js";
import ApiError from "../../../../utils/ApiError.js";
import { getAnalyticsWindow, istDayIndex, dateFromDayIndex } from "../analytics.service.js";

export const DAY = 86400;
export const OFFSET = 19800;
export const HOUR = 3600;
export const VIEWS = ["overview", "payments", "customers", "financials", "explore", "rewards", "transactions", "growth", "settlements"];
export const sqlTime = (epoch) => new Date(Math.floor(epoch * 1000)).toISOString().slice(0, 23).replace("T", " ");
export const isoTime = (epoch) => new Date(Math.floor(epoch * 1000)).toISOString();

export function reportingWindow(query = {}, now = Date.now() / 1000, { allowGateway = false } = {}) {
  const allowed = new Set(["view", "startDate", "endDate"]);
  if (allowGateway) { allowed.add("gateway"); allowed.add("omitTopEarners"); allowed.add("gatewayTableOnly"); }
  const view = query.view ?? "overview";
  const gateway = query.gateway ?? null;
  if ((Object.hasOwn(query,"gatewayTableOnly") && (view !== "overview" || query.gatewayTableOnly !== "1")) || (Object.hasOwn(query,"omitTopEarners") && (view !== "rewards" || query.omitTopEarners !== "1")) || !VIEWS.includes(view) || Object.keys(query).some(key => !allowed.has(key)) ||
      (Object.hasOwn(query,"gateway") && (!allowGateway || !validGatewayScope(view, query.gateway)))) {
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
    view, gateway, omitTopEarners: query.omitTopEarners === "1", gatewayTableOnly: query.gatewayTableOnly === "1", start, end, cutoff, previousStart: start - duration,
    previousCutoff: cutoff - duration, startDate, endDate, now,
    timezone: "Asia/Kolkata",
  };
}
