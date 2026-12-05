export function formatDmtPaise(value) {
  const paise = BigInt(value);
  return `₹${(paise / 100n).toLocaleString("en-IN")}.${String(paise % 100n).padStart(2, "0")}`;
}

export function verificationStatus(bank) {
  if (bank.status === "VERIFIED") return "Verified";
  if (bank.status === "EVIDENCE_UNAVAILABLE") return "Current verification is unavailable for this bank.";
  switch (bank.attempt?.status ?? bank.status) {
    case "AWAITING_ACCEPTANCE": return "Review the account holder name returned by verification.";
    case "DECLINED": return "Verified details were declined. This bank cannot receive a payout.";
    case "EVIDENCE_UNAVAILABLE": return "Current verification is unavailable for this bank.";
    case "BLOCKED": return "Request recorded. Verification is unavailable and no fee was charged.";
    case "UNKNOWN": return "Verification outcome is unknown. This bank cannot receive a payout.";
    case "FAILED": return "Verification failed. This bank cannot receive a payout.";
    case "QUEUED":
    case "SUBMITTED":
    case "PENDING": return "Verification pending. This bank cannot receive a payout.";
    default: return "Bank saved. Verification is required before payout.";
  }
}

export function bankRowAction(bank) {
  if (bank.status === "VERIFIED") return "Pay now";
  if (bank.attempt?.status === "AWAITING_ACCEPTANCE") return "Review verified details";
  if (bank.attempt?.status === "DECLINED") return null;
  if (bank.attempt || ["PENDING", "UNKNOWN", "EVIDENCE_UNAVAILABLE"].includes(bank.status)) return "Check status";
  if (bank.status === "NOT_VERIFIED") return "Verify bank";
  return null;
}

export function dmtBankRows(recipient) {
  return [
    ...(recipient?.verifiedBanks ?? []).map(bank => ({ ...bank, status: "VERIFIED" })),
    ...(recipient?.otherBanks ?? []).map(bank => bank.status === "VERIFIED" ? { ...bank, status: "EVIDENCE_UNAVAILABLE" } : bank),
  ];
}

export function dmtStatusBadge(bank) {
  if (bank.status === "VERIFIED") return { label: "Verified", tone: "Successful" };
  if (bank.status === "EVIDENCE_UNAVAILABLE") return { label: "Evidence unavailable", tone: "Pending" };
  switch (bank.attempt?.status ?? bank.status) {
    case "AWAITING_ACCEPTANCE": return { label: "Awaiting confirmation", tone: "Pending" };
    case "DECLINED": return { label: "Declined", tone: "Failed" };
    case "FAILED": return { label: "Verification failed", tone: "Failed" };
    case "UNKNOWN": return { label: "Outcome unknown", tone: "Pending" };
    case "BLOCKED": return { label: "Verification blocked", tone: "Pending" };
    case "EVIDENCE_UNAVAILABLE": return { label: "Evidence unavailable", tone: "Pending" };
    case "QUEUED":
    case "SUBMITTED":
    case "PENDING": return { label: "Pending", tone: "Pending" };
    default: return { label: "Unverified" };
  }
}

export function dmtReviewCharges(review) {
  const charges = [
    { label: "Principal", value: review.principalPaise },
    { label: "DMT slab charge", value: review.slabChargePaise },
  ];
  if (review.firstPayout) charges.push({
    label: "Account Verify charge on first successful payout", value: review.accountVerificationChargePaise,
  });
  return charges.map(({ label, value }) => ({
    label, amount: typeof value === "string" && /^\d+$/.test(value) ? formatDmtPaise(value) : "Unavailable",
  }));
}

export function dmtError(error) {
  switch (error?.response?.data?.code) {
    case "DMT_RECIPIENT_NAME_INVALID": return "Enter a valid recipient full name.";
    case "DMT_RECIPIENT_CITY_INVALID": return "Enter a valid recipient city.";
    case "DMT_RECIPIENT_DOB_INVALID": return "Enter a valid date of birth that is not in the future.";
    case "DMT_RECIPIENT_ALREADY_REGISTERED": return "This number is already saved with different details. Submit the mobile number again to open its saved record.";
    case "DMT_SCHEME_INACTIVE": return "DMT is inactive for your scheme. A payout preview is unavailable.";
    case "TRANSFER_PRICING_REQUIRED": return "Published DMT pricing is incomplete for your scheme.";
    case "TRANSFER_PRICING_UNAVAILABLE": return "Published DMT pricing is unavailable for your scheme.";
    case "DMT_SLAB_UNAVAILABLE": return "This amount is outside the published payout slabs.";
    case "ACCOUNT_VERIFICATION_QUOTE_EXPIRED": return "This verification quote expired. Get a new quote.";
    case "ACCOUNT_VERIFICATION_QUOTE_CHANGED": return "The bank or pricing changed. Refresh and get a new quote.";
    case "ACCOUNT_VERIFICATION_QUOTE_USED": return "A verification request already exists. Refresh its status.";
    case "DMT_BANK_UNVERIFIED": return "This bank needs current verification before a payout quote.";
    case "DMT_VERIFICATION_UNAVAILABLE": return "The verified details are unavailable or expired. Check the bank status.";
    case "DMT_VERIFICATION_SCHEME_UNAVAILABLE": return "Bank verification is unavailable under your current DMT scheme. You can still save banks.";
    case "DMT_MODE_INVALID": return "Choose a mode listed for this payout preview.";
    case "DMT_PREVIEW_CHANGED": return "The bank, pricing or first-payout charge changed. Prepare a new preview.";
    case "DMT_PREVIEW_EXPIRED": return "This payout preview expired. Prepare a new preview.";
    case "DMT_BANK_CATALOGUE_UNAVAILABLE": return "The bank catalogue is temporarily unavailable.";
    case "DMT_BANK_UNAVAILABLE": return "Choose an available bank from the catalogue.";
    case "DMT_BANK_ACCOUNT_INVALID": return "Enter a bank account number with 9 to 18 digits.";
    case "DMT_BANK_ACCOUNT_MISMATCH": return "Account numbers do not match.";
    case "DMT_BANK_HOLDER_INVALID": return "Enter a valid account holder name.";
    case "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE": return "This saved bank is unavailable. Choose another destination.";
    case "NOT_FOUND": return "This saved recipient or bank is unavailable.";
    case "CSRF_REJECTED": return "The browser request could not be verified. Reload and try again.";
    default: return error?.response?.status === 400 ? "Check the details you entered and try again." : "DMT is temporarily unavailable. Try again.";
  }
}

export function validateDmtBankDetails({ bankId, accountHolderName, accountNumber, accountNumberConfirmation }) {
  return Object.values(dmtBankFieldErrors({ bankId, accountHolderName, accountNumber, accountNumberConfirmation }))[0] ?? "";
}

export function dmtBankFieldErrors({ bankId, accountHolderName, accountNumber, accountNumberConfirmation }) {
  const errors = {};
  if (!bankId) errors.bankId = "Select a bank from the catalogue.";
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .’'-]*$/u.test(accountHolderName) || accountHolderName.length > 120) {
    errors.accountHolderName = "Enter a valid account holder name.";
  }
  if (!/^\d{9,18}$/.test(accountNumber)) errors.accountNumber = "Enter a bank account number with 9 to 18 digits.";
  if (!accountNumberConfirmation) errors.accountNumberConfirmation = "Enter the account number again.";
  else if (accountNumber !== accountNumberConfirmation) errors.accountNumberConfirmation = "Account numbers do not match.";
  return errors;
}

export function dmtBankSaveError(error) {
  if (error?.response?.data?.code === "PAYMENT_CAPABILITY_UNAVAILABLE") {
    return "Bank storage is temporarily unavailable. Retry with the same details.";
  }
  return dmtError(error);
}
