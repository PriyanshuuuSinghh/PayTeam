import { createPayoutService } from "./payout.service.js";

export function createDmtFundedReconciliationService({ repository }) {
  const { getPayout } = createPayoutService({ repository });

  return async function reconcileFundedPayout(input) {
    const result = await repository.reconcileDmtPayout(input);
    return getPayout({ userId: result.user_id, payoutId: result.id });
  };
}
