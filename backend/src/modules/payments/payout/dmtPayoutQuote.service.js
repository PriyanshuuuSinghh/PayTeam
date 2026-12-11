import ApiError from "../../../utils/ApiError.js";
import { conflict, invalid } from "../payment.errors.js";

export function createDmtPayoutQuoteService({
  repository,
  resolvePayoutRepository,
  developmentPayoutAvailable,
}) {
  function reviewPayout({ id, fingerprint, ...terms }) {
    return repository.previewDmtPayout(terms, { id, fingerprint });
  }

  return Object.freeze({
    previewPayout(terms) {
      return repository.previewDmtPayout(terms);
    },

    reviewPayout,

    async issuePayoutQuote({
      id,
      fingerprint,
      userId,
      recipientId,
      beneficiaryId,
      amount,
      mode,
      fundingMode = "WALLET",
    }) {
      if (fundingMode !== "WALLET" && fundingMode !== "DEVELOPMENT_TEST") {
        throw invalid("Choose a valid payout funding mode");
      }
      if (fundingMode === "DEVELOPMENT_TEST" && !developmentPayoutAvailable) {
        throw new ApiError(
          403,
          "Development provider testing is unavailable",
          [],
          "PAYOUT_POLICY_BLOCKED",
        );
      }

      const repo = resolvePayoutRepository(mode);
      const preview = await reviewPayout({
        id, fingerprint, userId, recipientId, beneficiaryId, amount, mode,
      });
      const quote = await repo.issuePayoutQuote({
        userId,
        beneficiaryId,
        principalPaise: preview.enteredAmountPaise,
        fundingMode,
      });
      if (
        quote.fundingMode !== fundingMode ||
        quote.principalPaise !== preview.transferAmountPaise ||
        quote.verificationEvidenceId !== preview.verificationEvidenceId ||
        quote.recipientId !== recipientId ||
        quote.transferMode !== mode ||
        BigInt(quote.feePaise) !==
          BigInt(preview.slabChargePaise) + BigInt(preview.instantChargePaise) ||
        quote.taxPaise !== "0" ||
        quote.discountPaise !== "0" ||
        quote.enteredAmountPaise !== preview.enteredAmountPaise ||
        quote.totalDebitPaise !== preview.enteredAmountPaise ||
        BigInt(quote.totalDebitPaise) !==
          BigInt(quote.principalPaise) + BigInt(quote.feePaise)
      ) {
        throw conflict("Payout terms changed; review again", "DMT_PREVIEW_CHANGED");
      }
      return quote;
    },
  });
}
