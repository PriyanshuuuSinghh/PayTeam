// Use only the owner-scoped API response, never status or amount from the return URL.
const gatewayNames = Object.freeze({
  SILVER_PG_1: "Nixa Silver 1",
  SILVER_PG_2: "Nixa Silver 2",
  SILVER_PG_3: "Nixa Silver 3",
  SILVER_PG_5: "Nixa Silver 5",
  PREMIUM_PG_3: "Nixa Premium 3",
});
export function gatewayName(code) {
  return typeof code === "string" && Object.hasOwn(gatewayNames, code)
    ? gatewayNames[code]
    : "Unknown gateway";
}
const providerPaid = (payment) =>
  payment.status === "SUCCESS" || payment.providerStatus === "SUCCESS";
const walletSettled = (payment) =>
  payment.walletCredited === true || payment.settlementStatus === "SETTLED";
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
  if (!providerPaid(payment))
    return payment.reconciliation_required
      ? "Awaiting verification or reconciliation"
      : "Awaiting verified payment";
  if (payment.reconciliation_required || payment.settlementStatus === "HELD")
    return "Held for reconciliation";
  if (payment.walletCredited === true || payment.settlementStatus === "SETTLED")
    return "Wallet credited";
  if (payment.settlementStatus === "AWAITING_FUNDS") return "Awaiting settlement funds";
  if (payment.settlementStatus === "AWAITING_RELEASE")
    return "T+1 holding period — awaiting automatic release";
  // Legacy records do not always expose a separate settlement state.
  if (
    !payment.settlementType &&
    payment.status === "SUCCESS" &&
    payment.walletCredit != null &&
    payment.walletCredited !== false
  )
    return "Wallet credited";
  return "Wallet credit pending";
}

export const invoicePath = (reference) =>
  "/user/payments/invoice?requestId=" + encodeURIComponent(reference);
export const invoiceIsFinal = (payment) => invoiceStatus(payment) !== "PENDING";
export const invoiceCanVerify = (payment) =>
  Boolean(payment) && payment.canVerify !== false && !invoiceIsFinal(payment) &&
  ["INITIATED", "PENDING"].includes(payment.status);

// Validate the identity of both ordinary reads and verification responses.
export function assertInvoiceResponse(payment, reference, message = "Invalid payment status response") {
  if (!payment || payment.request_id !== reference || typeof payment.status !== "string") {
    throw new Error(message);
  }
  return payment;
}

// Only honor the bounded recovery hint from a verified API response.
export function invoiceVerificationRetryAt(payment, now = Date.now()) {
  const seconds = payment?.verificationRetryAfterSeconds;
  return invoiceCanVerify(payment) && Number.isInteger(seconds) && seconds > 0 && seconds <= 120
    ? now + seconds * 1000
    : 0;
}

// Match the worker's nominal 30-second sweep rather than reading twice as often.
export function invoiceReadDelay(deadline, verifyAfter = 0, now = Date.now()) {
  const remaining = deadline - now;
  if (remaining <= 0) return null;
  const delay = verifyAfter > now ? Math.min(30000, verifyAfter - now) : 30000;
  return delay <= remaining ? delay : null;
}

export function invoiceLines(payment) {
  const status = invoiceStatus(payment);
  const settlement = invoiceSettlement(payment);
  const rows = [
    "Reference: " + payment.request_id,
    "Payment status: " + status,
    (providerPaid(payment) && status !== "REVERSED" && status !== "FAILED"
      ? "Amount paid: INR "
      : "Requested amount: INR ") + payment.amount,
    "Wallet settlement: " + settlement,
  ];
  rows.push("Gateway transaction ID: " + (payment.providerOrderId ?? "Not issued"));
  if (
    payment.bankReference &&
    payment.bankReference !== payment.providerOrderId &&
    payment.bankReference !== payment.request_id
  )
    rows.push("Bank reference (UTR): " + payment.bankReference);
  if (payment.settlementType)
    rows.push("Wallet loading: " + (payment.settlementType === "INSTANT" ? "Instant" : "T+1"));
  if (payment.paymentMethod) rows.push("Payment method: " + payment.paymentMethod);
  if (payment.serviceCharge != null) rows.push("Service charge: INR " + payment.serviceCharge);
  if (payment.settlementType === "INSTANT" && payment.instantCharge != null)
    rows.push("Instant charge: INR " + payment.instantCharge);
  if (payment.totalDeductions != null)
    rows.push("Total deductions: INR " + payment.totalDeductions);
  if (payment.walletCredit != null && status === "SUCCESS")
    rows.push(
      (settlement === "Wallet credited" ? "Wallet credit: INR " : "Expected wallet credit: INR ") +
        payment.walletCredit,
    );
  if (payment.coinsEarned != null && status === "SUCCESS")
    rows.push(
      (settlement === "Wallet credited" ? "Coins earned: " : "Expected coins: ") +
        payment.coinsEarned,
    );
  rows.push("Gateway: " + gatewayName(payment.gateway));
  if (providerPaid(payment) && status === "PENDING")
    rows.push("Provider payment confirmed; wallet settlement pending.");
  if (status !== "SUCCESS") rows.push("This invoice is not proof of a completed payment.");
  if (status === "SUCCESS" && settlement !== "Wallet credited")
    rows.push("Payment confirmed; wallet credit is not confirmed.");
  return rows;
}

// One customer-facing notice per invoice, prioritizing uncertainty over routine status.
export function invoiceNotice(payment) {
  const status = invoiceStatus(payment);
  if (
    status === "SUCCESS" &&
    (payment.reconciliation_required || payment.settlementStatus === "HELD")
  )
    return "Payment confirmed by the provider. Wallet credit is held for reconciliation.";
  if (status !== "PENDING") return null;
  if (payment.providerLookup === "NOT_FOUND")
    return "The provider cannot locate this order yet. Keep your reference; no payment or wallet credit has been confirmed.";
  if (payment.status === "INITIATED")
    return "Checkout creation could not be confirmed. Check this existing order before making another payment.";
  if (payment.providerStatus === "SUCCESS" || payment.status === "SUCCESS")
    return "Payment confirmed by the provider. Wallet settlement is still pending.";
  if (payment.verificationPending || payment.reconciliation_required)
    return "Payment verification is pending. Keep your transaction reference and do not pay again for this order.";
  return "Awaiting provider confirmation. Closing or cancelling checkout does not confirm failure.";
}

// Use the actual stored gateway order ID (not the numeric database primary key).
// A bank/UTR reference is distinct from PayTeam's own recoverable request ID.
export function invoiceDocument(payment, customer = {}) {
  const status = invoiceStatus(payment);
  const settlement = invoiceSettlement(payment);
  const paid = providerPaid(payment) && status !== "REVERSED" && status !== "FAILED";
  const credited = settlement === "Wallet credited";
  const usable = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
  const gatewayId = usable(payment.providerOrderId);
  const reference = usable(payment.request_id) ?? "Unavailable";
  const bankReference = usable(payment.bankReference);
  const mobile = usable(customer.mobile ?? customer.phone);
  // PayTeam owner invoice mobile: authenticated customer's own profile only.
  const account = [["Name", usable(customer.name) ?? "PayTeam customer"]];
  if (mobile) account.push(["Mobile", mobile]);
  const details = [["Service", "Add Money · " + gatewayName(payment.gateway)]];
  if (payment.settlementType)
    details.push(["Loading type", payment.settlementType === "INSTANT" ? "Instant" : "T+1"]);
  if (payment.paymentMethod) details.push(["Payment method", payment.paymentMethod]);
  if (bankReference && bankReference !== gatewayId && bankReference !== reference)
    details.push(["Bank reference (UTR)", bankReference]);
  const charges = [];
  if (paid) {
    if (payment.serviceCharge != null)
      charges.push(["Service charge", invoiceMoney(payment.serviceCharge)]);
    if (payment.settlementType === "INSTANT" && payment.instantCharge != null)
      charges.push(["Instant charge", invoiceMoney(payment.instantCharge)]);
    if (payment.totalDeductions != null)
      charges.push(["Total deductions", invoiceMoney(payment.totalDeductions)]);
    if (payment.walletCredit != null)
      charges.push([
        credited ? "Wallet credit" : "Expected wallet credit",
        invoiceMoney(payment.walletCredit),
      ]);
    if (payment.coinsEarned != null)
      charges.push([
        credited ? "Coins earned" : "Expected Coins",
        String(payment.coinsEarned)
          .replace(/(\.\d*?[1-9])0+$/, "$1")
          .replace(/\.0+$/, ""),
      ]);
  }
  const created = payment.createdAt ? new Date(payment.createdAt) : null;
  const date =
    created && Number.isFinite(created.getTime())
      ? new Intl.DateTimeFormat("en-IN", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "Asia/Kolkata",
        }).format(created) + " IST"
      : "Date unavailable";
  return {
    status,
    settlement,
    date,
    account,
    details,
    charges,
    gatewayId: gatewayId ?? "Not issued",
    reference,
    amount: invoiceMoney(payment.amount),
    totalLabel: paid ? "Total paid" : "Requested amount",
    notice:
      invoiceNotice(payment) ??
      (status === "FAILED"
        ? "Payment failed. No wallet credit was confirmed."
        : status === "REVERSED"
          ? "Payment reversed."
          : null),
    footer:
      status === "SUCCESS" ? "Thank you for using PayTeam." : "Keep this invoice for your records.",
  };
}
export function invoiceMoney(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? ""));
  if (!match) return "Not confirmed";
  const whole = match[1];
  const tail = whole.slice(-3),
    prefix = whole.slice(0, -3);
  const grouped = prefix ? prefix.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + tail : tail;
  return "₹" + grouped + "." + (match[2] ?? "").padEnd(2, "0");
}
