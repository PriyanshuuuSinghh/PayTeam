import ApiError from "../../../utils/ApiError.js";
import { PAYOUT_OPERATION, createPayoutService } from "./payout.service.js";

export function createDmtPayoutReadService({ repository, receiptRepository, developmentPayoutService }) {
  const payoutService = createPayoutService({ repository });
  const { getPayout } = createPayoutService({ repository: receiptRepository });

  return Object.freeze({
    getPayout,
    readDevelopmentPayout({ userId, payoutId }) {
      if (!developmentPayoutService) {
        throw new ApiError(404, "Payout not found", [], "NOT_FOUND");
      }
      return developmentPayoutService.read({
        userId,
        payoutId,
      });
    },
    async readPayoutAttempt({ userId, idempotencyKey }) {
      const development =
        developmentPayoutService &&
        (await developmentPayoutService.readByKey({
          userId,
          idempotencyKey,
        }));
      const funded = await repository.findIdempotentPayout({
        userId,
        operation: PAYOUT_OPERATION,
        idempotencyKey,
      });
      if (development && funded) {
        throw new ApiError(
          409,
          "Payout request key is ambiguous; contact support",
          [],
          "PAYOUT_OUTCOME_CONFLICT",
        );
      }
      const previous = development || funded;
      if (!previous) {
        throw new ApiError(404, "Payout attempt not found", [], "NOT_FOUND");
      }
      return previous.developmentUnfunded
        ? previous
        : payoutService.getPayout({
            userId,
            payoutId: previous.id,
          });
    },
  });
}
