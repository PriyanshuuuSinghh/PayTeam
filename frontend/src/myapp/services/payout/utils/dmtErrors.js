import { paymentErrorMessage } from "../../add-money/paymentErrors.js";
import { formatDmtPaise } from "./dmtFormatters.js";

export function dmtError(error) {
  switch (error?.response?.data?.code) {
    case "FINANCIAL_KYC_CONFIG_INVALID":
    case "FINANCIAL_KYC_REQUIRED":
      return paymentErrorMessage(error);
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
      return "This bank needs current verification before a payout.";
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
      return "This payout preview expired. Prepare a new preview.";
    case "PAYOUT_QUOTE_USED":
      return "This payout was already submitted. Check your previous payout before trying again.";
    case "IDEMPOTENCY_KEY_REUSED":
      return "This payout request key belongs to another transfer. Check your previous payout.";
    case "PAYOUT_SUBMISSION_IN_PROGRESS":
      return "This payout is being processed. Check its status before retrying.";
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

export function dmtBankSaveError(error) {
  if (error?.response?.data?.code === "PAYMENT_CAPABILITY_UNAVAILABLE") {
    return "Bank storage is temporarily unavailable. Retry with the same details.";
  }
  return dmtError(error);
}
