import { bbpsInvoicePath } from "../services/bbps/bbpsPaymentView.js";
import { dmtInvoicePath } from "../services/payout/transaction/dmtInvoice.js";
import {
  gatewayName,
  invoicePath,
  invoiceStatus,
} from "../services/add-money/payinInvoice.js";

const dateFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  dateStyle: "medium",
  timeStyle: "short",
});
const moneyFormat = /^\d+\.\d{2}$/;
const statusLabels = {
  SUCCESS: "Successful",
  FAILED: "Failed",
  INITIATED: "Initiated",
  PENDING: "Pending",
  UNKNOWN: "Outcome unknown",
  CANCELLED: "Cancelled",
  REVERSED: "Reversed",
  REFUNDED: "Refunded",
};

export function mapTransactionRow(row) {
  const source =
    row.source ??
    (row.kind === "payin"
      ? "ADD_MONEY"
      : row.kind === "payout"
        ? "DMT_WALLET"
        : row.kind === "bbps" ? "BBPS" : null);
  const amount = row.transferAmount ?? row.amount;
  if (
    !["ADD_MONEY", "DMT_WALLET", "DMT_DEVELOPMENT", "BBPS"].includes(source) ||
    !/^\d+$/.test(String(row.id)) ||
    typeof row.requestId !== "string" ||
    !row.requestId ||
    typeof amount !== "string" ||
    !moneyFormat.test(amount) ||
    typeof row.status !== "string"
  ) {
    throw new Error("Invalid transaction record");
  }
  const payin = source === "ADD_MONEY";
  const merchantFunded = source === "DMT_DEVELOPMENT";
  const bbps = source === "BBPS";
  const status = row.kind === "payin" ? invoiceStatus(row) : row.status;
  const date = new Date(row.createdAt);
  return {
    id: `${source}:${row.id}`,
    date:
      row.createdAt && Number.isFinite(date.getTime())
        ? dateFormat.format(date)
        : "—",
    service: payin
      ? "Add Money"
      : merchantFunded
        ? "DMT payout · Merchant funded"
        : bbps ? "Credit card bill payment" : "Payout",
    description:
      row.gateway && payin
        ? `${gatewayName(row.gateway)} · ${row.requestId}`
        : row.requestId,
    invoiceUrl: payin
      ? invoicePath(row.requestId)
      : bbps ? bbpsInvoicePath(row.requestId) : dmtInvoicePath(row.id, merchantFunded),
    amount,
    status: Object.hasOwn(statusLabels, status)
      ? statusLabels[status]
      : "Outcome unknown",
  };
}
