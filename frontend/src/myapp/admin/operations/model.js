const formatter = new Intl.NumberFormat("en-IN");
export function amount(value) {
  if (!/^\d+$/.test(String(value ?? ""))) return "—";
  const paise = BigInt(value);
  return `₹${formatter.format(paise / 100n)}.${String(paise % 100n).padStart(2, "0")}`;
}
export function toPaise(value) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(value.trim())
  )
    throw new Error("Enter a valid amount with at most two decimal places.");
  const [whole, fraction = ""] = value.trim().split(".");
  return (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"))).toString();
}
export function date(value) {
  if (!value) return "—";
  const raw =
    typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value)
      ? value.replace(" ", "T") + "Z"
      : value;
  const timestamp = new Date(raw);
  return Number.isFinite(timestamp.getTime())
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }).format(timestamp)
    : "—";
}
const labels = {
  PG: "Payment gateway",
  PAYOUT: "Payout",
  BBPS: "BBPS",
  OPEN: "Open",
  IN_REVIEW: "In review",
  IN_PROGRESS: "In progress",
  WAITING_CUSTOMER: "Awaiting customer",
  RESOLVED: "Reviewed / resolved",
  REJECTED: "Rejected",
  UNREVIEWED: "Unreviewed",
  DISMISSED: "Dismissed",
  ESCALATED: "Escalated",
  EXTERNAL_REFUND_RECORDED: "External refund recorded",
  NOT_REFUNDABLE: "Not refundable",
  MISMATCH_CONFIRMED: "Discrepancy recorded",
  MATCHED: "Observation matched",
  ALL_ACTIVE: "All active customers",
  CUSTOMER: "Customer",
  INFO: "Information",
  IMPORTANT: "Important",
  URGENT: "Urgent",
  READ: "Read",
  UNREAD: "Unread",
  RELEASED: "Wallet released",
};
export const label = (value) =>
  labels[value] ??
  String(value ?? "—")
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/^./, (char) => char.toUpperCase());
export function filters(now = Date.now()) {
  const to = new Date(now + 19800000).toISOString().slice(0, 10);
  const from = new Date(Date.parse(to) - 29 * 86400000)
    .toISOString()
    .slice(0, 10);
  return { from, to, status: "all", search: "", page: "1", pageSize: "25" };
}
export const formatCount = (value) =>
  value == null ? "—" : formatter.format(value);
export const errorText = (error) =>
  error?.response?.data?.message ||
  error?.message ||
  "Something went wrong. Try again.";
