import pool from "../../../config/db.js";
import { guardPaymentDatabaseCall } from "../payment.errors.js";
import { payoutId } from "./payoutTerms.js";

export const PAYOUT_SELECT = `SELECT CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS user_id, CAST(beneficiary_id AS CHAR) AS beneficiary_id, request_id, idempotency_payload_hash,
  CAST(amount_paise AS CHAR) AS amount_paise, CAST(total_debit_paise AS CHAR) AS total_debit_paise,
  quote_id, currency, status, reconciliation_required, provider_reference, provider_utr
  FROM payouts`;

export function createPayoutReceiptRepository(db = pool) {
  async function findPayoutForUser({ userId, payoutId: id }) {
    const parameters = [payoutId(id), payoutId(userId)];
    const [rows] = await guardPaymentDatabaseCall(() => db.execute(
      `${PAYOUT_SELECT} WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED)`,
      parameters,
    ));
    return rows[0] || null;
  }

  return { findPayoutForUser };
}
