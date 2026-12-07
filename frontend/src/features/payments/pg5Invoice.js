// Use only the owner-scoped API response, never status or amount from the return URL.
const gatewayNames = Object.freeze({ SILVER_PG_2: "Nixa Silver 2", SILVER_PG_3: "Nixa Silver 3", SILVER_PG_5: "Nixa Silver 5", PREMIUM_PG_3: "Nixa Premium 3" });
export function gatewayName(code) { return typeof code === "string" && Object.hasOwn(gatewayNames, code) ? gatewayNames[code] : "Unknown gateway"; }
const providerPaid = payment => payment.status === "SUCCESS" || payment.providerStatus === "SUCCESS";
const walletSettled = payment => payment.walletCredited === true || payment.settlementStatus === "SETTLED";
export function invoiceStatus(payment) {
  if (payment.status === "REVERSED") return "REVERSED";
  if (payment.status === "FAILED") return "FAILED";
  if (providerPaid(payment)) {
    if (payment.settlementType === "INSTANT" && !walletSettled(payment)) return "PENDING";
    return "SUCCESS";
  }
  return "PENDING";
}

export function invoiceSettlement(payment) {
  const status = invoiceStatus(payment);
  if (status === "FAILED" || status === "REVERSED") return "Not credited";
  if (!providerPaid(payment)) return payment.reconciliation_required ? "Awaiting verification or reconciliation" : "Awaiting verified payment";
  if (payment.reconciliation_required || payment.settlementStatus === "HELD") return "Held for reconciliation";
  if (payment.walletCredited === true || payment.settlementStatus === "SETTLED") return "Wallet credited";
  if (payment.settlementStatus === "AWAITING_FUNDS") return "Awaiting settlement funds";
  if (payment.settlementStatus === "AWAITING_RELEASE") return "T+1 holding period — awaiting automatic release";
  // Legacy records do not always expose a separate settlement state.
  if (!payment.settlementType && payment.status === "SUCCESS" && payment.walletCredit != null && payment.walletCredited !== false) return "Wallet credited";
  return "Wallet credit pending";
}

export const invoicePath = reference => "/user/payments/invoice?requestId=" + encodeURIComponent(reference);
export const invoiceIsFinal = payment => invoiceStatus(payment) !== "PENDING";
export const invoiceCanVerify = payment => !invoiceIsFinal(payment) && ["INITIATED", "PENDING"].includes(payment.status);

export function invoiceLines(payment) {
  const status = invoiceStatus(payment);
  const settlement = invoiceSettlement(payment);
  const rows = ["Reference: " + payment.request_id, "Payment status: " + status,
    (providerPaid(payment) && status !== "REVERSED" && status !== "FAILED" ? "Amount paid: INR " : "Requested amount: INR ") + payment.amount,
    "Wallet settlement: " + settlement];
  if (payment.settlementType) rows.push("Wallet loading: " + (payment.settlementType === "INSTANT" ? "Instant" : "T+1"));
  if (payment.paymentMethod) rows.push("Payment method: " + payment.paymentMethod);
  if (payment.serviceCharge != null) rows.push("Service charge: INR " + payment.serviceCharge);
  if (payment.settlementType === "INSTANT" && payment.instantCharge != null) rows.push("Instant charge: INR " + payment.instantCharge);
  if (payment.totalDeductions != null) rows.push("Total deductions: INR " + payment.totalDeductions);
  if (payment.walletCredit != null && status === "SUCCESS") rows.push((settlement === "Wallet credited" ? "Wallet credit: INR " : "Expected wallet credit: INR ") + payment.walletCredit);
  if (payment.coinsEarned != null && status === "SUCCESS") rows.push((settlement === "Wallet credited" ? "Coins earned: " : "Expected coins: ") + payment.coinsEarned);
  rows.push("Gateway: " + gatewayName(payment.gateway));
  if (providerPaid(payment) && status === "PENDING") rows.push("Provider payment confirmed; wallet settlement pending.");
  if (status !== "SUCCESS") rows.push("This invoice is not proof of a completed payment.");
  if (status === "SUCCESS" && settlement !== "Wallet credited") rows.push("Payment confirmed; wallet credit is not confirmed.");
  return rows;
}

 // One customer-facing notice per invoice, prioritizing uncertainty over routine status.
export function invoiceNotice(payment) {
  const status = invoiceStatus(payment);
  if (status === "SUCCESS" && (payment.reconciliation_required || payment.settlementStatus === "HELD")) return "Payment confirmed by the provider. Wallet credit is held for reconciliation.";
  if (status !== "PENDING") return null;
  if (payment.providerLookup === "NOT_FOUND") return "The provider cannot locate this order yet. Keep your reference; no payment or wallet credit has been confirmed.";
  if (payment.status === "INITIATED") return "Checkout creation could not be confirmed. Check this existing order before making another payment.";
  if (payment.providerStatus === "SUCCESS" || payment.status === "SUCCESS") return "Payment confirmed by the provider. Wallet settlement is still pending.";
  if (payment.verificationPending || payment.reconciliation_required) return "Payment verification is pending. Keep your transaction reference and do not pay again for this order.";
  return "Awaiting provider confirmation. Closing or cancelling checkout does not confirm failure.";
}
