import { invoiceMoney } from "../../add-money/payinInvoice.js";

export function dmtInvoicePath(payoutId, developmentUnfunded = false) {
  return `/user/payments/dmt/invoice?payoutId=${encodeURIComponent(payoutId)}${developmentUnfunded ? "&source=development" : ""}`;
}

export function dmtInvoiceStatus(payout) {
  return ["PENDING", "SUCCESS", "FAILED", "UNKNOWN", "CANCELLED"].includes(
    payout?.status,
  )
    ? payout.status
    : "UNKNOWN";
}

export function dmtInvoiceMessage(payout) {
  switch (dmtInvoiceStatus(payout)) {
    case "SUCCESS":
      return "Payout completed. Keep this reference for your records.";
    case "FAILED":
      return "Payout failed. Check the final transaction record before trying again.";
    case "CANCELLED":
      return "Payout cancelled.";
    case "PENDING":
      return "Transfer initiated. The bank has not confirmed its final outcome yet.";
    default:
      return "The payout outcome is uncertain. Do not submit the same transfer again while it is being reconciled.";
  }
}

export function dmtInvoiceDocument(payout, customer = {}) {
  const status = payout.reconciliation_required ? "UNKNOWN" : dmtInvoiceStatus(payout);
  const account = [["Name", customer.name || "PayTeam customer"]];
  const mobile = customer.mobile ?? customer.phone;
  if (mobile) account.push(["Mobile", mobile]);
  const details = [["Service", "Payout · Bank transfer"], ["Payout ID", String(payout.payoutId)]];
  if (payout.utr) details.push(["Bank reference (UTR)", payout.utr]);
  const development = payout.developmentUnfunded === true;
  const charges = [["Transfer amount", invoiceMoney(payout.amount)]];
  if (payout.totalDebit != null && !development) charges.push(["Original quoted wallet debit", invoiceMoney(payout.totalDebit)]);
  const messages = {
    SUCCESS: "Transfer completed", PENDING: "Awaiting bank confirmation",
    FAILED: "Transfer failed", CANCELLED: "Transfer cancelled", UNKNOWN: "Awaiting reconciliation",
  };
  return {
    title: "Payout Invoice", date: "Date unavailable", status, account, details, charges,
    gatewayId: payout.providerReference || "Not issued", reference: payout.request_id || "Unavailable",
    amount: invoiceMoney(payout.amount), totalLabel: "Transfer amount",
    settlementLabel: "Payment outcome", settlement: messages[status],
    notice: [
      development && "Historical development payout. No PayTeam wallet funds were held or debited. The provider may have transferred real funds.",
      dmtInvoiceMessage({ ...payout, status }),
    ].filter(Boolean).join(" "),
    footer: status === "SUCCESS" ? "Keep this invoice for your records." : "This invoice is not proof of a completed transfer.",
  };
}
