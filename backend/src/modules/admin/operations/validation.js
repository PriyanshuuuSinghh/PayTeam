import ApiError from "../../../utils/ApiError.js";

export const invalid = (message) => new ApiError(400, message);
export const notFound = () => new ApiError(404, "Record not found");
export const conflict = (message) =>
  new ApiError(409, message, [], "OPERATIONS_CONFLICT");
const MAX_ID = 18446744073709551615n;
export function id(value, field = "ID") {
  if (
    typeof value !== "string" ||
    !/^[1-9]\d{0,19}$/.test(value) ||
    BigInt(value) > MAX_ID
  )
    throw invalid(`Invalid ${field}`);
  return value;
}
export function actorId(value) {
  // The auth guard owns the subject; never take actor IDs from the request body.
  if (typeof value === "number" && !Number.isSafeInteger(value))
    throw invalid("Invalid authenticated subject");
  return id(String(value));
}
export function fields(value, allowed) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw invalid("Unexpected fields");
  return value;
}
export function choice(value, choices, field) {
  if (!choices.includes(value)) throw invalid(`Invalid ${field}`);
  return value;
}
export function text(value, max, field, optional = false) {
  if (optional && (value === undefined || value === null || value === ""))
    return null;
  if (
    typeof value !== "string" ||
    /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value)
  )
    throw invalid(`Invalid ${field}`);
  const result = value.trim();
  if (optional && !result) return null;
  if (!result || [...result].length > max)
    throw invalid(`${field} must contain 1–${max} characters`);
  return result;
}
export function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= 4294967295)
    throw invalid("Invalid revision");
  return value;
}
export function key(value) {
  if (
    typeof value !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      value,
    )
  )
    throw invalid("Invalid request key");
  return value.toLowerCase();
}
export function paise(value, field, allowZero = false) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,17})$/.test(value) ||
    (!allowZero && value === "0")
  )
    throw invalid(`Invalid ${field} (integer paise required)`);
  return value;
}
export function reference(value) {
  const result = text(value, 64, "Transaction reference");
  if (!/^[\x21-\x7e]+$/.test(result))
    throw invalid("Invalid transaction reference");
  return result;
}
const DAY = 86400000;
const validDate = (value) =>
  typeof value === "string" &&
  /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
export function listQuery(query, statuses, now = Date.now()) {
  fields(query, ["from", "to", "page", "pageSize", "status", "search"]);
  const today = new Date(now + 19800000).toISOString().slice(0, 10);
  const to = query.to ?? today;
  // Default relative to the chosen end date, not the machine time zone.
  if (!validDate(to)) throw invalid("Invalid end date");
  const from =
    query.from ??
    new Date(Date.parse(to) - 29 * DAY).toISOString().slice(0, 10);
  if (
    !validDate(from) ||
    from > to ||
    to > today ||
    Date.parse(to) - Date.parse(from) > 89 * DAY
  )
    throw invalid("Choose a valid date range of up to 90 days");
  const rawPage = query.page ?? "1",
    rawSize = query.pageSize ?? "25";
  if (
    typeof rawPage !== "string" ||
    !/^[1-9]\d{0,4}$/.test(rawPage) ||
    typeof rawSize !== "string" ||
    !["10", "25", "50"].includes(rawSize)
  )
    throw invalid("Invalid pagination");
  const page = Number(rawPage),
    pageSize = Number(rawSize);
  if ((page - 1) * pageSize > 100000)
    throw invalid("Narrow the date range or search");
  const search = text(query.search, 64, "Search", true);
  const start = Date.parse(from + "T00:00:00+05:30");
  const sqlDate = (time) =>
    new Date(time).toISOString().slice(0, 23).replace("T", " ");
  return {
    from,
    to,
    start: sqlDate(start),
    end: sqlDate(Date.parse(to + "T00:00:00+05:30") + DAY),
    page,
    pageSize,
    offset: (page - 1) * pageSize,
    status: choice(query.status ?? "all", ["all", ...statuses], "status"),
    search,
  };
}
export function expectedRevision(row, expected) {
  if (Number(row.revision) !== revision(expected))
    throw conflict("This record changed. Refresh before trying again.");
}
