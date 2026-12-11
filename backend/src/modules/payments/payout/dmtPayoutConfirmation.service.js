import ApiError from "../../../utils/ApiError.js";
import { invalid } from "../payment.errors.js";
import { dispatchDmtPayout } from "./dmtPayoutExecution.js";
import { createPayoutService } from "./payout.service.js";

export function createDmtPayoutConfirmationService({
  resolvePayoutRepository,
  payoutProvider,
  developmentPayoutService,
}) {
  return Object.freeze({
    async confirmPayout({
      userId,
      quoteId,
      fingerprint,
      mode,
      recipientNumber,
      emailId,
      latitude,
      longitude,
      idempotencyKey,
    }) {
      const repository = resolvePayoutRepository(mode);
      const fundingMode = await repository.payoutQuoteFundingMode({
        userId,
        quoteId,
      });
      if (!fundingMode) {
        throw new ApiError(404, "Payout quote not found", [], "NOT_FOUND");
      }

      const confirmation = {
        userId,
        quoteId,
        fingerprint,
        idempotencyKey,
        dispatchDetails: { mobileNumber: recipientNumber, emailId, latitude, longitude },
      };
      if (fundingMode === "DEVELOPMENT_TEST") {
        if (!developmentPayoutService) {
          throw new ApiError(
            403,
            "Development provider testing is unavailable",
            [],
            "PAYOUT_POLICY_BLOCKED",
          );
        }
        return developmentPayoutService.confirm({ ...confirmation, mode });
      }
      if (fundingMode !== "WALLET") {
        throw invalid("Invalid payout funding mode");
      }

      const { created, transaction } = await repository.confirmPayoutQuote(confirmation);
      if (created) {
        await dispatchDmtPayout(repository, payoutProvider, transaction.request_id);
      }
      return createPayoutService({ repository }).getPayout({
        userId,
        payoutId: transaction.id,
      });
    },
  });
}
