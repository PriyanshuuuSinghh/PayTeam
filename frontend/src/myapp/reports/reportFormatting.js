import { csvCell } from "../../utils/csv.js";
export { csvCell } from "../../utils/csv.js";
import { gatewayName, invoiceMoney, invoiceDocument } from "../services/add-money/payinInvoice.js";
import { bbpsInvoiceDocument } from "../services/bbps/bbpsPaymentView.js";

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
// Report the saved PayTeam status, not just the observed provider status.
export function pgStatusCheckMessage(result, requestId) {
  if (result?.requestId !== requestId ||
      !["INITIATED", "PENDING", "SUCCESS", "FAILED", "REVERSED"].includes(result.status) ||
      typeof result.flagged !== "boolean") throw new Error("Invalid status check response");

  switch (result.verificationResult) {
    case "VERIFIED_NOT_APPLIED":
      return "Provider status checked, but PayTeam could not safely apply it. Reconciliation required.";
    case "NOT_FOUND":
      return "Provider could not find the transaction. This is not a confirmed failure.";
    case "DEFERRED":
      return "Status verification is not due yet. Check again shortly.";
    case "NOT_CHECKED":
      return "No new provider verification. The latest PayTeam status will be shown in the report.";
    case "VERIFIED":
      if (result.flagged) return "Provider checked. Transaction requires reconciliation.";
      return "Recorded payment status: " + result.status +
        (result.status === "SUCCESS" && result.settlementStatus === "AWAITING_RELEASE"
          ? " · Wallet settlement awaiting release." : ".");
    default:
      throw new Error("Invalid status check response");
  }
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
    ...(includeWallet ? [includeCustomer ? "Main wallet balance (INR)" : "Posted wallet change (INR)"] : []),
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
        ...(includeWallet ? [numeric(includeCustomer ? row.mainWalletBalance : row.walletDelta)] : []),
      )
      .join(","),
  );
  return "\uFEFF" + [headers.map(csvCell).join(","), ...values].join("\r\n");
}

export const invoiceServiceNames = { pg: "Add Money", payout: "Payout", bbps: "Credit card bill payment" };

export function adminInvoiceDocument(row) {
  const { kind } = row;
  const customer = { name: row.customerName, mobile: row.customerMobile };
  if ((kind === "pg" && row.payment) || kind === "bbps") {
    const doc = kind === "pg" ? invoiceDocument(row.payment, customer) : bbpsInvoiceDocument({
      status: row.rawStatus, orderId: row.requestId, billAmount: row.principal,
      customerPayable: row.total, serviceCharge: row.serviceCharge,
      providerReference: row.providerReference, bankReference: row.bankReference,
      coinsCredited: row.coinsCredited, createdAt: row.createdAt,
      completedAt: row.completedAt, refundedAt: row.refundedAt,
    }, customer);
    doc.account.push(["Customer ID", row.customerId]);
    doc.charges.push(["Net posted main wallet movement", walletDisplay(row.walletDelta).text]);
    return doc;
  }
  const status = ["REFUNDED", "REVERSED", "CANCELLED"].includes(row.rawStatus)
    ? row.rawStatus : row.status === "SUCCESS" && !row.needsReconciliation ? "SUCCESS"
      : row.status === "FAILED" ? "FAILED" : "PENDING";
  const date = value => value ? reportDate(value).join(" ").trim() + " IST" : "Date unavailable";
  const details = [["Service", invoiceServiceNames[kind]], ["Provider / gateway", transactionDetail(row)]];
  if (row.paymentMethod) details.push(["Payment method", row.paymentMethod]);
  if (row.bankReference) details.push(["Bank reference", row.bankReference]);
  if (row.settlementMode) details.push(["Settlement mode", row.settlementMode]);
  if (row.completedAt) details.push(["Completed", date(row.completedAt)]);
  if (row.refundedAt) details.push(["Refunded at", date(row.refundedAt)]);
  const principalLabel = kind === "pg" ? "Requested amount" : kind === "payout" ? "Transfer amount" : "Bill payment amount";
  const totalLabel = kind === "pg" ? "Quoted payable amount" : "Original quoted wallet debit";
  const charges = [[principalLabel, invoiceMoney(row.principal)]];
  if (row.serviceCharge != null) charges.push(["PayTeam service charge", invoiceMoney(row.serviceCharge)]);
  if (kind === "bbps") charges.push(["Coins credited", row.coinsCredited ?? "Not confirmed"]);
  if (status === "REFUNDED" && kind === "bbps") charges.push(["Refunded amount", invoiceMoney(row.total)]);
  if (row.settlementStatus) charges.push(["Settlement status", row.settlementStatus]);
  return {
    title: "Payment Invoice", date: date(row.createdAt), status,
    account: [["Name", row.customerName || "Not available"], ["Customer ID", row.customerId], ...(row.customerMobile ? [["Mobile", row.customerMobile]] : [])],
    details, charges, gatewayId: row.providerReference || "Not issued", reference: row.requestId || "Unavailable",
    amount: invoiceMoney(row.principal), totalLabel, totalAmount: invoiceMoney(row.total),
    settlementLabel: "Net posted main wallet movement", settlement: walletDisplay(row.walletDelta).text,
    notice: status === "PENDING" && row.needsReconciliation ? "Pending review" : reportStatus(row),
    footer: status === "SUCCESS" ? "Keep this invoice for your records." : "This invoice is not proof of a completed payment.",
  };
}
