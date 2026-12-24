import ApiError from "../../../../utils/ApiError.js";
import { payoutId } from "../transfer/payoutTerms.js";
import { PAYOUT_SELECT } from "../financial/payoutPersistence.js";

export function createPayoutHistoryRepository({ db }) {
  return {
    async findPayoutForUser({ userId, payoutId: id }) {
      const [rows] = await db.execute(
        `${PAYOUT_SELECT} WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED)`,
        [payoutId(id), payoutId(userId)],
      );
      return rows[0] || null;
    },
  };
}
