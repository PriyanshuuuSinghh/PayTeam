import { formatMoney, count } from "../../components/workspace/format.js";
import { invoicePath } from "../services/add-money/payinInvoice.js";
import { dmtInvoicePath } from "../services/payout/transaction/dmtInvoice.js";
import { bbpsInvoicePath } from "../services/bbps/bbpsPaymentView.js";

const moneyPattern = /^-?\d+\.\d{2}$/;
const idPattern = /^[1-9]\d{0,19}$/;
const validId = value => typeof value === "string" && idPattern.test(value) && BigInt(value) <= 18446744073709551615n;
const referencePattern = /^[A-Za-z0-9._:-]{8,64}$/;
const bbpsReferencePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const coinPattern = /^\d+(?:\.\d{1,6})?$/;
export const sourceLabels = Object.freeze({
  payin: "Add Money",
  payout: "Bank Transfer",
  bbps: "Bill Payments (BBPS)",
  verification: "Bank verification",
  other: "Other",
});
export const emptyFilters = Object.freeze({ direction: "", source: "", from: "", to: "" });
const dateFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short",
});
export function statementTime(value) {
  return value && Number.isFinite(new Date(value).getTime()) ? dateFormat.format(new Date(value)) : "—";
}
export function mapWalletSummary(data) {
  if (!data || ![data.balance, data.settlementBalance].every(v => typeof v === "string" && moneyPattern.test(v)) ||
      typeof data.coinsCredited !== "string" || !coinPattern.test(data.coinsCredited))
    throw new Error("Invalid wallet summary");
  return { balance: data.balance, settlementBalance: data.settlementBalance, coinsCredited: data.coinsCredited };
}
export function formatWalletCoins(value) {
  if (typeof value !== "string" || !coinPattern.test(value)) return "—";
  const [whole, fraction = ""] = value.split(".");
  const decimal = fraction.replace(/0+$/, "");
  return count.format(BigInt(whole)) + (decimal ? "." + decimal : "");
}
export function mapWalletStatement(page) {
  if (!page || !Array.isArray(page.items) || page.items.length > 20 ||
      !page.items.every(row => row && validId(row.id) &&
        Object.hasOwn(sourceLabels, row.source) &&
        [row.amount, row.balanceBefore, row.balanceAfter].every(value => typeof value === "string" && moneyPattern.test(value))) ||
      (page.nextCursor !== null && page.nextCursor !== page.items.at(-1)?.id))
    throw new Error("Invalid wallet statement");
  return page;
}
export function walletMovement(row) {
  const delta = BigInt(row.balanceAfter.replace(".", "")) - BigInt(row.balanceBefore.replace(".", ""));
  const abs = delta < 0n ? -delta : delta;
  const amount = formatMoney(`${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`);
  const direction = delta > 0n ? "in" : delta < 0n ? "out" : "neutral";
  let label = sourceLabels[row.source] ?? sourceLabels.other;
  if (row.movementReason === "BBPS_REFUND" && row.source === "bbps" && direction === "in") label = "Bill payment refund";
  else if (row.movementReason === "PAYOUT_RELEASE" && row.source === "payout" && direction === "in") label = "Bank transfer release";
  else if (row.entryType === "CASHBACK") label = "Cashback";
  return { direction, label, formatted: (direction === "in" ? "+" : direction === "out" ? "−" : "") + amount };
}
export function movementInvoice(row) {
  if (typeof row.transactionReference !== "string" || !referencePattern.test(row.transactionReference)) return null;
  if (row.source === "payin") return invoicePath(row.transactionReference);
  if (row.source === "bbps" && bbpsReferencePattern.test(row.transactionReference)) return bbpsInvoicePath(row.transactionReference);
  if (row.source === "payout" && validId(row.payoutId)) return dmtInvoicePath(row.payoutId);
  return null;
}
