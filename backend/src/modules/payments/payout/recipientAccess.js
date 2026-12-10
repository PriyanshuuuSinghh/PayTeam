import {
  isValidMobile,
  normalizeMobile,
} from "../../../utils/validationHelper.js";
import { fingerprintPayoutRecipientNumber } from "../../kyc/bank-details/bankAccountEncryption.js";
import { hashIdempotencyPayload } from "../paymentIdempotency.js";
import { invalid, unavailable } from "../payment.errors.js";
import { getRuntimeEnvironment } from "../../../config/env.js";

export function recipientNumberFingerprint(payerId, number) {
  if (!isValidMobile(number))
    throw invalid("Enter a valid recipient mobile number");
  try {
    return fingerprintPayoutRecipientNumber(payerId, normalizeMobile(number));
  } catch {
    throw unavailable("Recipient storage is unavailable");
  }
}

export function verificationDestinationFingerprint(row) {
  return hashIdempotencyPayload({
    gateway: row.gateway,
    reference: row.provider_beneficiary_reference,
  });
}

export async function currentRecipientEvidence(
  connection,
  payerId,
  row,
  { lock = false } = {},
) {
  // Development-waived evidence must never authorize a production payout.
  const runtime = getRuntimeEnvironment();
  const rejectWaiver =
    !["development", "test"].includes(runtime) ||
    process.env.APP_ENV !== runtime;
  const [[evidence]] = await connection.execute(
    `SELECT CAST(e.id AS CHAR) AS id FROM dmt_destination_verification_evidence e
    WHERE e.beneficiary_id = ? AND e.payer_id = ? AND e.recipient_id = ? AND e.destination_fingerprint = ?
      AND e.revoked_at IS NULL
      AND (e.valid_until > UTC_TIMESTAMP(3) OR EXISTS (
        SELECT 1 FROM dmt_verification_acceptances accepted
        WHERE accepted.evidence_id=e.id AND accepted.declined_at IS NULL
      ))
      ${
        rejectWaiver
          ? `AND NOT EXISTS (SELECT 1 FROM dmt_verification_acceptances a
        JOIN dmt_verification_fee_events f ON f.attempt_id=a.attempt_id AND f.kind='WAIVED_DEV'
        WHERE a.evidence_id=e.id)`
          : ""
      }
    ORDER BY e.valid_until DESC, e.id DESC LIMIT 1${lock ? " FOR SHARE" : ""}`,
    [row.id, payerId, row.recipientId, verificationDestinationFingerprint(row)],
  );
  return evidence?.id ?? null;
}
