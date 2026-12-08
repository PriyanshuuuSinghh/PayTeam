export function dmtInvoicePath(payoutId) {
  return `/user/payments/dmt/invoice?payoutId=${encodeURIComponent(payoutId)}`;
}

export function dmtInvoiceStatus(payout) {
  return ["PENDING", "SUCCESS", "FAILED", "UNKNOWN", "CANCELLED"].includes(payout?.status)
    ? payout.status : "UNKNOWN";
}

export function dmtInvoiceMessage(payout) {
  switch (dmtInvoiceStatus(payout)) {
    case "SUCCESS": return "Payout completed. Keep this reference for your records.";
    case "FAILED": return "Payout failed. Check the final transaction record before trying again.";
    case "CANCELLED": return "Payout cancelled.";
    case "PENDING": return "Transfer initiated. The bank has not confirmed its final outcome yet.";
    default: return "The payout outcome is uncertain. Do not submit the same transfer again while it is being reconciled.";
  }
}
