export function normalizeRecipientNumber(value) {
  const digits = String(value ?? "").replace(/[\s()-]/g, "");
  return /^([6-9]\d{9})$/.test(digits) ? `+91${digits}` : "";
}

export function payoutSubmissionBlock({
  modeAvailable,
  previousAttempt,
  email,
  location,
  recipientNumber,
  verifiedDestination,
}) {
  if (!modeAvailable)
    return "Payout is unavailable for this transfer mode. Choose another mode.";
  if (previousAttempt)
    return "An earlier payout may still be processing. Check that attempt before starting another transfer.";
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
