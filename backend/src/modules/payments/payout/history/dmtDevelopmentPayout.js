import pool from "../../../../config/db.js";
import { invalid } from "../../payment.errors.js";
import { payoutId } from "../transfer/payoutTerms.js";

const format = (value) =>
  `${BigInt(value) / 100n}.${String(BigInt(value) % 100n).padStart(2, "0")}`;
function publicRecord(row) {
  return {
    payoutId: row.id,
    request_id: row.requestId,
    amount: format(row.principalPaise),
    totalDebit: format(BigInt(row.principalPaise) + BigInt(row.feePaise)),
    currency: "INR",
    status: row.status,
    reconciliation_required: Boolean(row.reconciliationRequired),
    developmentUnfunded: true,
    providerReference: row.providerReference || null,
    utr: row.utr || null,
  };
}

// Viewing an existing receipt never needs a provider or an execution policy.
export async function readDevelopmentReceipt({ userId, payoutId: id }, db = pool) {
  payoutId(userId);
  payoutId(id);
  const [[row]] = await db.execute(
    `SELECT CAST(id AS CHAR) AS id, request_id AS requestId,
      CAST(amount_paise AS CHAR) AS principalPaise, CAST(fee_paise AS CHAR) AS feePaise,
      status, reconciliation_required AS reconciliationRequired,
      provider_reference AS providerReference, utr
     FROM dmt_dev_unfunded_payouts
     WHERE id=CAST(? AS UNSIGNED) AND user_id=CAST(? AS UNSIGNED)`,
    [id, userId],
  );
  if (!row) throw invalid("Development payout not found");
  return publicRecord(row);
}
