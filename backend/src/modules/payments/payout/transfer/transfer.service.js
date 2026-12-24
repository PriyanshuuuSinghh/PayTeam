import ApiError from "../../../../utils/ApiError.js";
import { createPayoutService } from "./payout.service.js";
import { dispatchDmtPayout } from "../dispatch/dmtPayoutExecution.js";

function invalidAvailability() {
  throw new ApiError(
    503,
    "Approved DMT payout limits or mode are unavailable",
    [],
    "PAYOUT_POLICY_BLOCKED",
  );
}

export function createDmtTransferService({
  repository,
  payoutRepositoryForMode,
  payoutProvider,
  policyForMode,
}) {
  function payoutRepository(mode) {
    if (!payoutProvider) {
      throw new ApiError(503, "DMT payouts are disabled", [], "NOT_CONFIGURED");
    }
    try {
      policyForMode(mode);
    } catch {
      invalidAvailability();
    }
    return payoutRepositoryForMode(mode);
  }

  return {
    previewPayout(input) {
      return repository.previewDmtPayout(input);
    },
    async reviewPayout(terms, review, wallet, fundingMode) {
      if (wallet) {
        if (fundingMode !== "WALLET")
          throw new ApiError(400, "Wallet funding is required", [], "DMT_FUNDING_INVALID");
        payoutRepository(terms.mode);
      }
      const preview = await repository.previewDmtPayout(terms, review);
      return wallet ? { ...preview, fundingMode: "WALLET" } : preview;
    },
    async payPayout({
      userId,
      previewId,
      fingerprint,
      mode,
      recipientNumber,
      emailId,
      latitude,
      longitude,
      idempotencyKey,
    }) {
      const repo = payoutRepository(mode);
      const dispatchDetails = {
        mobileNumber: recipientNumber,
        emailId,
        latitude,
        longitude,
      };
      const result = await repo.confirmDmtPayout({
        userId,
        previewId,
        fingerprint,
        idempotencyKey,
        dispatchDetails,
      });
      if (result.created) {
        await dispatchDmtPayout(
          repo,
          payoutProvider,
          result.transaction.request_id,
        );
      }
      return createPayoutService({ repository: repo }).getPayout({
        userId,
        payoutId: result.transaction.id,
      });
    },

    async readPayoutAttempt({ userId, key }) {
      const previous = await repository.findIdempotentPayout({
        userId,
        operation: "PAYOUT",
        idempotencyKey: key,
      });
      if (!previous) {
        throw new ApiError(404, "Payout attempt not found", [], "NOT_FOUND");
      }
      return createPayoutService({ repository }).getPayout({
        userId,
        payoutId: previous.id,
      });
    },
  };
}
