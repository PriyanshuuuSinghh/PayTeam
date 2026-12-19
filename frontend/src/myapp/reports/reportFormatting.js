import { gatewayName, invoiceMoney } from "../services/add-money/payinInvoice.js";

const day = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dateFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});
const dayKey = (date) => {
  const parts = Object.fromEntries(day.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};
export function initialReportFilters(now = new Date()) {
  return {
    from: dayKey(new Date(now.getTime() - 6 * 86400000)),
    to: dayKey(now),
    q: "",
    status: "all",
    kind: "all",
  };
}
export function reportDate(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime())
    ? [dateFormat.format(date), timeFormat.format(date)]
    : ["—", ""];
}
export const transactionDetail = (row) =>
  row.kind === "pg" ? gatewayName(row.gateway) : row.kind === "bbps" ? "Inspay" : "Bank transfer";
export function reportStatus(row) {
  if (row.kind === "bbps" && row.rawStatus === "REFUNDED") return "Refunded";
  if (row.kind === "bbps" && row.rawStatus === "FAILED") return "Failed · awaiting refund";
  if (row.status === "SUCCESS") return "Successful";
  if (row.rawStatus === "REVERSED") return "Reversed";
  if (row.rawStatus === "CANCELLED") return "Cancelled";
  if (row.status === "FAILED") return "Failed";
  if (row.needsReconciliation || row.rawStatus === "UNKNOWN") return "Pending review";
  return "Pending";
}
export function walletDisplay(value) {
  if (value == null) return { text: "—", tone: "neutral" };
  const match = /^(-?)(\d+(?:\.\d{1,2})?)$/.exec(String(value));
  if (!match) return { text: "—", tone: "neutral" };
  const nonzero = /[1-9]/.test(match[2]);
  return {
    text: (nonzero ? (match[1] ? "−" : "+") : "") + invoiceMoney(match[2]),
    tone: nonzero ? (match[1] ? "danger" : "success") : "neutral",
  };
}
// Protect spreadsheet users from formula execution via provider-controlled strings.
export function csvCell(value) {
  let text = String(value ?? "");
  if (/^[\s\uFEFF]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export function reportCsv(rows, includeWallet, includeCustomer = false) {
  const headers = [
    "Date & Time (IST)",
    ...(includeCustomer ? ["Customer ID", "Customer name"] : []),
    "Service",
    "Transaction Details",
    "PayTeam reference",
    "Provider reference",
    "Bank reference",
    "Amount (INR)",
    "Status",
    ...(includeWallet ? ["Posted wallet change (INR)"] : []),
  ];
  const numeric = (value) =>
    /^-?\d+(?:\.\d{1,2})?$/.test(String(value ?? "")) ? String(value) : "";
  const values = rows.map((row) =>
    [
      reportDate(row.createdAt).join(" ").trim(),
      ...(includeCustomer ? [row.customerId, row.customerName] : []),
      row.service,
      transactionDetail(row),
      row.requestId,
      row.providerReference,
      row.bankReference,
    ]
      .map(csvCell)
      .concat(
        numeric(row.amount),
        csvCell(reportStatus(row)),
        ...(includeWallet ? [numeric(row.walletDelta)] : []),
      )
      .join(","),
  );
  return "\uFEFF" + [headers.map(csvCell).join(","), ...values].join("\r\n");
}
