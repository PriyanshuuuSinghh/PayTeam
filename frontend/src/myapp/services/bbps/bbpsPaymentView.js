// The server owns pricing, eligibility and the final payment status.
export function createBbpsAttempt({ result, opcode, mobile, card, pan, key, now = Date.now() }) {
  if (
    result?.paymentAvailable !== true || !result.quote || !result.enquiryId ||
    !(Date.parse(result.expiresAt) > now) ||
    !/^\d{10}$/.test(mobile) || !/^\d{4}$/.test(card) ||
    !opcode || !key ||
    (result.panRequired && !/^[A-Z]{5}\d{4}[A-Z]$/.test(pan))
  ) return null;
  return {
    key,
    body: {
      enquiryId: result.enquiryId, opcode, mobile, card,
      ...(result.panRequired ? { pan } : {}),
    },
  };
}

// Only use an explicitly identified pre-debit rejection to unlock a first attempt.
// After an ambiguous response even these errors cannot prove no order exists.
export function definiteBbpsRejection(code) {
  const messages = {
    BBPS_INSUFFICIENT_WALLET: "Insufficient available main wallet balance.",
    BBPS_PAYMENT_DISABLED: "Payment is not currently enabled.",
    BBPS_ENQUIRY_EXPIRED: "Bill enquiry expired. Fetch the bill again.",
    BBPS_QUOTE_CHANGED: "Pricing has changed. Fetch the bill again.",
    BBPS_AMOUNT_UNSUPPORTED: "This bill is outside the supported payment limits.",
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
