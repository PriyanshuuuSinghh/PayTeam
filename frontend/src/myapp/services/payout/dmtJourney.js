export function formatDmtPaise(value) {
  const paise = BigInt(value);
  return `₹${(paise / 100n).toLocaleString("en-IN")}.${String(paise % 100n).padStart(2, "0")}`;
}

export function verificationOffer(bank) {
  const attempt = bank.attempt;
  return bank.status === "NOT_VERIFIED" &&
    attempt?.status === "AWAITING_ACCEPTANCE" &&
    attempt.id &&
    typeof attempt.verifiedAccountHolderName === "string" &&
    attempt.verifiedAccountHolderName.trim()
    ? attempt
    : null;
}

export function verificationStatus(bank) {
  if (bank.status === "VERIFIED") return "Verified";
  if (bank.status === "EVIDENCE_UNAVAILABLE")
    return "Current verification is unavailable for this bank.";
  switch (bank.attempt?.status ?? bank.status) {
    case "AWAITING_ACCEPTANCE":
      return verificationOffer(bank)
        ? "Review the account holder name returned by verification."
        : "The confirmation details are unavailable. Contact support.";
    case "DECLINED":
      return "Verified details were declined. This bank cannot receive a payout.";
    case "EVIDENCE_UNAVAILABLE":
      return "The verification offer expired or is unavailable. Contact support if you still need to verify this bank.";
    case "BLOCKED":
      return "An earlier request was recorded without contacting the provider. Verify this bank when live verification is available.";
    case "UNKNOWN":
      return "We could not confirm the earlier verification. You can try again or remove this bank.";
    case "FAILED":
      return "The provider did not verify this bank account. Check the saved details and add a corrected bank account if needed.";
    case "QUEUED":
    case "SUBMITTED":
    case "PENDING":
      return "Verification is pending. Check status for updates.";
    default:
      return "Bank saved. Verification is required before payout.";
  }
}

export function bankRowAction(bank) {
  if (bank.status === "VERIFIED") return "Pay now";
  if (verificationOffer(bank)) return "Review verified details";
  if (bank.status === "NOT_VERIFIED" && bank.attempt?.status === "UNKNOWN")
    return "Verify again";
  if (
    bank.status === "NOT_VERIFIED" &&
    ["QUEUED", "SUBMITTED", "PENDING"].includes(bank.attempt?.status)
  )
    return "Check status";
  if (bank.attempt?.status === "DECLINED") return null;
  // A historical record-only attempt can be queued now that execution is enabled.
  if (bank.status === "NOT_VERIFIED" && bank.attempt?.status === "BLOCKED")
    return "Verify bank";
  // No provider status enquiry is configured. Do not offer a button that only
  // reloads the same UNKNOWN, FAILED or expired-evidence state.
  if (
    bank.attempt ||
    ["PENDING", "UNKNOWN", "EVIDENCE_UNAVAILABLE"].includes(bank.status)
  )
    return null;
  if (bank.status === "NOT_VERIFIED") return "Verify bank";
  return null;
}

export function dmtBankRows(recipient) {
  return [
    ...(recipient?.verifiedBanks ?? []).map((bank) => ({
      ...bank,
      status: "VERIFIED",
    })),
    ...(recipient?.otherBanks ?? []).map((bank) =>
      bank.status === "VERIFIED"
        ? { ...bank, status: "EVIDENCE_UNAVAILABLE" }
        : bank,
    ),
  ];
}

export function dmtStatusBadge(bank) {
  if (bank.status === "VERIFIED")
    return { label: "Verified", tone: "Successful" };
  if (bank.status === "EVIDENCE_UNAVAILABLE")
    return { label: "Evidence unavailable", tone: "Pending" };
  switch (bank.attempt?.status ?? bank.status) {
    case "AWAITING_ACCEPTANCE":
      return {
        label: verificationOffer(bank)
          ? "Awaiting confirmation"
          : "Details unavailable",
        tone: "Pending",
      };
    case "DECLINED":
      return { label: "Declined", tone: "Failed" };
    case "FAILED":
      return { label: "Verification failed", tone: "Failed" };
    case "UNKNOWN":
      return { label: "Outcome unknown", tone: "Pending" };
    case "BLOCKED":
      return { label: "Verification blocked", tone: "Pending" };
    case "EVIDENCE_UNAVAILABLE":
      return { label: "Evidence unavailable", tone: "Pending" };
    case "QUEUED":
    case "SUBMITTED":
    case "PENDING":
      return { label: "Pending", tone: "Pending" };
    default:
      return { label: "Unverified" };
  }
}

export function dmtReviewCharges(review, developmentUnfunded = false) {
  const charges = [
    {
      label: developmentUnfunded
        ? "Entered amount (unfunded test)"
        : "Wallet debit (entered amount)",
      value: review.enteredAmountPaise,
    },
    { label: "DMT slab charge", value: review.slabChargePaise },
  ];
  if (review.instantChargePaise && BigInt(review.instantChargePaise) > 0n) {
    charges.push({ label: "Instant charge", value: review.instantChargePaise });
  }
  charges.push({ label: "Bank receives", value: review.transferAmountPaise });
  return charges.map(({ label, value }) => ({
    label,
    amount:
      typeof value === "string" && /^\d+$/.test(value)
        ? formatDmtPaise(value)
        : "Unavailable",
  }));
}

export function payoutSubmissionBlock({
  modeAvailable,
  previousAttempt,
  email,
  location,
  recipientNumber,
  verifiedDestination,
  fundingMode,
  developmentAvailable,
}) {
  if (!modeAvailable)
    return "Payout is unavailable for this transfer mode. Choose another mode.";
  if (previousAttempt)
    return "An earlier payout may still be processing. Check that attempt before starting another transfer.";
  if (fundingMode === "DEVELOPMENT_TEST" && !developmentAvailable)
    return "Development provider testing is unavailable.";
  if (!verifiedDestination)
    return "Wait for the verified bank details to load before paying.";
  if (!/^\+91[6-9]\d{9}$/.test(recipientNumber || ""))
    return "Confirm the recipient mobile number before paying.";
  if (!/^\S+@\S+\.\S+$/.test(email?.trim() || ""))
    return "Enter a valid recipient email address before paying.";
  if (!location)
    return "Select Use my location to provide the payout location before paying.";
  return "";
}

export function dmtError(error) {
  switch (error?.response?.data?.code) {
    case "DMT_RECIPIENT_NAME_INVALID":
      return "Enter a valid recipient full name.";
    case "DMT_RECIPIENT_CITY_INVALID":
      return "Enter a valid recipient city.";
    case "DMT_RECIPIENT_DOB_INVALID":
      return "Enter a valid date of birth that is not in the future.";
    case "DMT_RECIPIENT_ALREADY_REGISTERED":
      return "This number is already saved with different details. Submit the mobile number again to open its saved record.";
    case "DMT_SCHEME_INACTIVE":
      return "DMT is inactive for your scheme. A payout preview is unavailable.";
    case "TRANSFER_PRICING_REQUIRED":
      return "Published DMT pricing is incomplete for your scheme.";
    case "TRANSFER_PRICING_UNAVAILABLE":
      return "Published DMT pricing is unavailable for your scheme.";
    case "DMT_SLAB_UNAVAILABLE":
      return "This amount is outside the published payout slabs.";
    case "ACCOUNT_VERIFICATION_QUOTE_EXPIRED":
      return "This verification quote expired. Get a new quote.";
    case "ACCOUNT_VERIFICATION_QUOTE_CHANGED":
      return "The bank or pricing changed. Recheck the verification charge.";
    case "ACCOUNT_VERIFICATION_QUOTE_USED":
      return "A verification request already exists. Refresh its status.";
    case "ACCOUNT_VERIFICATION_RETRY_UNAVAILABLE":
      return "This bank's verification status changed. Refresh the saved bank list before trying again.";
    case "DMT_BANK_REMOVE_UNAVAILABLE":
      return "This bank cannot be removed now. Refresh the saved bank list.";
    case "DMT_BANK_UNVERIFIED":
      return "This bank needs current verification before a payout quote.";
    case "DMT_VERIFICATION_UNAVAILABLE":
      return "The verification offer expired or is unavailable. Review the saved bank status.";
    case "DMT_VERIFICATION_INSUFFICIENT_FUNDS":
      return "Insufficient main wallet balance for the displayed bank verification charge. Add funds and try again.";
    case "DMT_VERIFICATION_SCHEME_UNAVAILABLE":
      return "Bank verification is inactive or unavailable under your current DMT scheme. Contact support.";
    case "ACCOUNT_VERIFICATION_ALREADY_VERIFIED":
      return "This bank is already verified. Review the refreshed saved bank status.";
    case "ACCOUNT_VERIFICATION_INELIGIBLE":
      return "This bank is ineligible for live verification. Contact support.";
    case "NOT_CONFIGURED":
      return "This service is unavailable right now.";
    case "DMT_MODE_INVALID":
      return "Choose a mode listed for this payout preview.";
    case "DMT_PREVIEW_CHANGED":
      return "The bank, pricing or first-payout charge changed. Prepare a new preview.";
    case "DMT_PREVIEW_EXPIRED":
      return "This payout preview expired. Prepare a new preview.";
    case "PAYOUT_POLICY_BLOCKED":
      return "Payout limits or pricing are unavailable. Try again later.";
    case "PAYOUT_QUOTE_CHANGED":
      return "Payout details changed. Review the amount and bank again.";
    case "PAYOUT_QUOTE_EXPIRED":
      return "The final payout quote expired. Prepare a new preview.";
    case "PAYOUT_QUOTE_USED":
      return "This payout was already submitted. Check your previous payout before trying again.";
    case "IDEMPOTENCY_KEY_REUSED":
      return "This payout request key belongs to another transfer. Check your previous payout.";
    case "PAYOUT_OUTCOME_CONFLICT":
      return "The recorded payout outcome conflicts with this request. Contact support.";
    case "PAYOUT_INSUFFICIENT_FUNDS":
      return "Insufficient MAIN wallet balance for the total payout debit.";
    case "PAYOUT_ELIGIBILITY_INSUFFICIENT":
      return "The wallet does not have enough cleared, withdrawable funds for this payout.";
    case "PAYOUT_ELIGIBILITY_INCOMPLETE":
      return "Payout funding evidence is incomplete. Contact support.";
    case "PAYOUT_LIMIT_EXCEEDED":
      return "This payout exceeds an approved transaction or daily limit.";
    case "PAYOUT_AMOUNT_BELOW_CHARGES":
      return "Enter an amount greater than the published payout charges.";
    case "DMT_TRANSFER_BELOW_MINIMUM": {
      const { transferAmountPaise, minimumTransferPaise, minimumEnteredPaise } =
        error.response.data.errors?.[0] ?? {};
      if (
        [transferAmountPaise, minimumTransferPaise, minimumEnteredPaise].every(
          (value) => typeof value === "string" && /^\d{1,19}$/.test(value),
        )
      ) {
        return `The bank would receive ${formatDmtPaise(transferAmountPaise)}. The provider minimum is ${formatDmtPaise(minimumTransferPaise)}. Enter at least ${formatDmtPaise(minimumEnteredPaise)} with the current fee.`;
      }
      return "The transfer after fees is below the provider minimum. Increase the total amount and review the new quote.";
    }
    case "DMT_BANK_CATALOGUE_UNAVAILABLE":
      return "The bank catalogue is temporarily unavailable.";
    case "DMT_BANK_UNAVAILABLE":
      return "Choose an available bank from the catalogue.";
    case "DMT_BANK_ACCOUNT_INVALID":
      return "Enter a bank account number with 9 to 18 digits.";
    case "DMT_BANK_ACCOUNT_MISMATCH":
      return "Account numbers do not match.";
    case "DMT_BANK_HOLDER_INVALID":
      return "Enter a valid account holder name.";
    case "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE":
      return "This saved bank is unavailable. Choose another destination.";
    case "NOT_FOUND":
      return "This saved recipient or bank is unavailable.";
    case "CSRF_REJECTED":
      return "The browser request could not be verified. Reload and try again.";
    default:
      return error?.response?.status === 400
        ? "Check the details you entered and try again."
        : "DMT is temporarily unavailable. Try again.";
  }
}

export function validateDmtBankDetails({
  bankId,
  accountHolderName,
  accountNumber,
  accountNumberConfirmation,
}) {
  return (
    Object.values(
      dmtBankFieldErrors({
        bankId,
        accountHolderName,
        accountNumber,
        accountNumberConfirmation,
      }),
    )[0] ?? ""
  );
}

export function dmtBankFieldErrors({
  bankId,
  accountHolderName,
  accountNumber,
  accountNumberConfirmation,
}) {
  const errors = {};
  if (!bankId) errors.bankId = "Select a bank from the catalogue.";
  if (
    !/^[\p{L}\p{M}][\p{L}\p{M} .’'-]*$/u.test(accountHolderName) ||
    accountHolderName.length > 120
  ) {
    errors.accountHolderName = "Enter a valid account holder name.";
  }
  if (!/^\d{9,18}$/.test(accountNumber))
    errors.accountNumber = "Enter a bank account number with 9 to 18 digits.";
  if (!accountNumberConfirmation)
    errors.accountNumberConfirmation = "Enter the account number again.";
  else if (accountNumber !== accountNumberConfirmation)
    errors.accountNumberConfirmation = "Account numbers do not match.";
  return errors;
}

export function dmtBankSaveError(error) {
  if (error?.response?.data?.code === "PAYMENT_CAPABILITY_UNAVAILABLE") {
    return "Bank storage is temporarily unavailable. Retry with the same details.";
  }
  return dmtError(error);
}
