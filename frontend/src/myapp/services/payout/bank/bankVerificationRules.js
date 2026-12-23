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
