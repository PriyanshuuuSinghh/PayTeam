import { invoiceMoney } from "../add-money/payinInvoice.js";

// The server owns pricing, eligibility and the final payment status.
// Compare canonical decimal strings without floating-point rounding.
export function normalizeBbpsAmount(value) {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return whole + "." + fraction.padEnd(2, "0");
}

export function canReviewBbpsAmount(amount, limits) {
  const normalized = normalizeBbpsAmount(amount);
  if (!normalized || !limits) return false;
  const value = Number(normalized);
  return value >= Number(limits.minimum) && value <= Number(limits.maximum);
}

export function createBbpsAttempt({ result, amount, opcode, mobile, card, pan, key, now = Date.now() }) {
  if (
    result?.paymentAvailable !== true || !result.quote || !result.enquiryId ||
    !(Date.parse(result.expiresAt) > now) ||
    normalizeBbpsAmount(amount) !== result.quote.billAmount ||
    !/^\d{10}$/.test(mobile) || !/^\d{4}$/.test(card) ||
    !opcode || !key ||
    (result.panRequired && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan))
  ) return null;
  return {
    key,
    body: {
      enquiryId: result.enquiryId, opcode, mobile, card,
      amount: result.quote.billAmount, expectedCustomerPayable: result.quote.customerPayable,
      ...(result.panRequired ? { pan } : {}),
    },
  };
}

// Only use an explicitly identified pre-debit rejection to unlock a first attempt.
// After an ambiguous response even these errors cannot prove no order exists.
export function definiteBbpsRejection(code) {
  const messages = {
    BBPS_INSUFFICIENT_WALLET: "Insufficient available main wallet balance. Choose a lower amount or add funds.",
    BBPS_PAYMENT_DISABLED: "Payment is not currently enabled.",
    BBPS_ENQUIRY_EXPIRED: "Bill enquiry expired. Fetch the bill again.",
    BBPS_QUOTE_CHANGED: "Pricing has changed. Fetch the bill again.",
    BBPS_AMOUNT_UNSUPPORTED: "Choose an amount within the supported payment limits.",
    BBPS_INPUT_INVALID: "Review the payment details and fetch the bill again.",
    BBPS_OPERATOR_INVALID: "This issuer is no longer available.",
    FINANCIAL_KYC_REQUIRED: "Complete KYC approval before using BBPS.",
  };
  return Object.hasOwn(messages, code) ? messages[code] : null;
}

export function validBbpsReceipt(receipt, orderId, quote) {
  return Boolean(
    receipt && typeof receipt.orderId === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(receipt.orderId) &&
    (!orderId || receipt.orderId === orderId) &&
    ["PENDING", "SUCCESS", "FAILED", "REFUNDED"].includes(receipt.status) &&
    ["billAmount", "serviceCharge", "customerPayable"].every(
      (field) => typeof receipt[field] === "string" && /^\d+\.\d{2}$/.test(receipt[field]) &&
        (!quote || quote[field] === receipt[field]),
    ),
  );
}

export function bbpsInvoicePath(orderId) {
  return "/user/payments/bbps/invoice?orderId=" + encodeURIComponent(orderId);
}

const receiptDate = value => {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
      }).format(date) + " IST"
    : "Date unavailable";
};

export function bbpsInvoiceDocument(order, customer = {}) {
  const status = order.status;
  const account = [["Name", customer.name || "PayTeam customer"]];
  const mobile = customer.mobile ?? customer.phone;
  if (mobile) account.push(["Mobile", mobile]);
  const details = [
    ["Service", "Credit card bill payment"],
    ["Provider", "Inspay"],
    ["Payment method", "Main wallet"],
  ];
  if (order.bankReference) details.push(["Operator / bank ref.", order.bankReference]);
  if (order.completedAt) details.push(["Completed", receiptDate(order.completedAt)]);
  if (order.refundedAt) details.push(["Refunded at", receiptDate(order.refundedAt)]);
  const charges = [
    ["Bill payment amount", invoiceMoney(order.billAmount)],
    ["PayTeam service charge", invoiceMoney(order.serviceCharge)],
    ["Coins credited", String(order.coinsCredited ?? "Not confirmed").replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "")],
  ];
  if (status === "REFUNDED") charges.push(["Original wallet debit", invoiceMoney(order.customerPayable)]);
  const settlement = {
    SUCCESS: ["Bill payment confirmed", null],
    PENDING: ["Wallet debited · confirmation pending", "Do not submit this bill payment again while provider confirmation is pending."],
    FAILED: ["Wallet debited · awaiting refund", "Inspay confirmed failure. The full original debit is awaiting admin refund."],
    REFUNDED: ["Full debit returned to main wallet", "The bill payment failed and the full original debit has been refunded."],
  }[status];
  return {
    title: "BBPS Invoice",
    date: receiptDate(order.createdAt),
    status,
    account, details, charges,
    gatewayId: order.providerReference || "Not issued",
    reference: order.orderId,
    amount: invoiceMoney(order.billAmount),
    totalAmount: invoiceMoney(order.customerPayable),
    totalLabel: status === "REFUNDED" ? "Total refunded" : "Total wallet debit",
    settlementLabel: "Payment outcome",
    settlement: settlement[0],
    notice: settlement[1],
    footer: status === "SUCCESS" ? "Thank you for using PayTeam." : "Keep this invoice for your records. This is not proof of a successful bill payment.",
  };
}
