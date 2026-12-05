import { isValidMobile, normalizeMobile } from "../../../utils/validationHelper.js";
import { fingerprintPayoutRecipientNumber } from "../../kyc/bank-details/bankAccountEncryption.js";
import { hashIdempotencyPayload } from "../paymentIdempotency.js";
import { invalid, unavailable } from "../payment.errors.js";

export function recipientNumberFingerprint(payerId, number) {
  if (!isValidMobile(number)) throw invalid("Enter a valid recipient mobile number");
  try { return fingerprintPayoutRecipientNumber(payerId, normalizeMobile(number)); }
  catch { throw unavailable("Recipient storage is unavailable"); }
}

export function verificationDestinationFingerprint(row) {
  return hashIdempotencyPayload({ gateway: row.gateway, reference: row.provider_beneficiary_reference });
}

export async function currentRecipientEvidence(connection, payerId, row, { lock = false } = {}) {
  const [[evidence]] = await connection.execute(`SELECT CAST(id AS CHAR) AS id FROM dmt_destination_verification_evidence
    WHERE beneficiary_id = ? AND payer_id = ? AND recipient_id = ? AND destination_fingerprint = ?
      AND revoked_at IS NULL AND valid_until > UTC_TIMESTAMP(3)
    ORDER BY valid_until DESC, id DESC LIMIT 1${lock ? " FOR SHARE" : ""}`,
  [row.id, payerId, row.recipientId, verificationDestinationFingerprint(row)]);
  return evidence?.id ?? null;
}
