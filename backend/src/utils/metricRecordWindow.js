import ApiError from "./ApiError.js";

const indiaOffsetSeconds = 5.5 * 3600; // Asia/Kolkata is UTC+05:30 year-round.
const daySeconds = 24 * 3600;

export function getKolkataDayWindow(now = Math.floor(Date.now() / 1000)) {
  const start =
    Math.floor((now + indiaOffsetSeconds) / daySeconds) * daySeconds -
    indiaOffsetSeconds;
  return { start, end: start + daySeconds };
}

export function parseMetricRecordWindow(from, to) {
  if (
    typeof from !== "string" ||
    typeof to !== "string" ||
    !/^-?\d{1,12}$/.test(from) ||
    !/^-?\d{1,12}$/.test(to) ||
    Number(from) >= Number(to) ||
    Number(to) > Math.floor(Date.now() / 1000) + 60
  ) {
    throw new ApiError(
      400,
      "Invalid metric record window",
      [],
      "VALIDATION_ERROR",
    );
  }
  return { start: Number(from), end: Number(to) };
}
