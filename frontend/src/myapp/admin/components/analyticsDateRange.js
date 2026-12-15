const todayInIndia = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Kolkata",
});
const dayMs = 86_400_000;
const analyticsTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export function analyticsToday(now = new Date()) {
  return todayInIndia.format(now);
}

const dateWithYear = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const dateWithoutYear = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export function formatAnalyticsPeriod(range) {
  const { startDate, endDate } = range;
  const first = new Date(`${startDate}T00:00:00Z`);
  const last = new Date(`${endDate}T00:00:00Z`);
  if (startDate === endDate) return dateWithYear.format(last);
  const startFormatter =
    startDate.slice(0, 4) === endDate.slice(0, 4)
      ? dateWithoutYear
      : dateWithYear;
  return `${startFormatter.format(first)} – ${dateWithYear.format(last)}`;
}

export function formatToday(date) {
  return `Today · ${dateWithoutYear.format(new Date(`${date}T00:00:00Z`))} · IST`;
}

export function formatAnalyticsTime(iso) {
  return analyticsTime.format(new Date(iso)).toUpperCase();
}

export function readAnalyticsRange(params, today) {
  if (!params.has("startDate") && !params.has("endDate")) return undefined;
  const range = {
    startDate: params.get("startDate"),
    endDate: params.get("endDate"),
  };
  return analyticsRangeError(range, today) ? undefined : range;
}

export function unresolvedFilters({ window, asOf }, page = 1) {
  return { startDate: window.startDate, endDate: window.endDate, asOf, page };
}

export function analyticsRangeError(
  { startDate, endDate },
  today = analyticsToday(),
) {
  const dates = [startDate, endDate];
  if (dates.some((date) => !date)) return "Enter both start and end dates.";
  const timestamps = dates.map((date) => Date.parse(`${date}T00:00:00Z`));
  if (
    dates.some(
      (date, index) =>
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(timestamps[index]) ||
        new Date(timestamps[index]).toISOString().slice(0, 10) !== date,
    )
  ) {
    return "Enter valid calendar dates.";
  }
  if (startDate > endDate)
    return "The start date must be on or before the end date.";
  if (endDate > today) return "The end date cannot be after today in IST.";
  if (timestamps[1] - timestamps[0] >= 31 * dayMs)
    return "Select a range of 31 days or fewer.";
  return "";
}
