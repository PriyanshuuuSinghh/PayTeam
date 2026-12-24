import ApiError from "../../../../utils/ApiError.js";
import { conflict, invalid, unavailable } from "../../payment.errors.js";
import { payoutId, safeBeneficiary } from "../transfer/payoutTerms.js";
import {
  currentRecipientEvidence,
  recipientNumberFingerprint,
  verificationDestinationFingerprint,
} from "./recipientAccess.js";
import { recoverExpiredRecipientSubmissions } from "../beneficiaries/verification/accountVerificationWorkflow.js";

const missing = () =>
  new ApiError(404, "Saved recipient or bank not found", [], "NOT_FOUND");
const destinationFields = `CAST(b.id AS CHAR) AS id, b.display_name, b.masked_account_reference, b.verification_status,
  b.status, b.gateway, b.provider_beneficiary_reference, b.bank_catalogue_id AS catalogueId, b.bank_catalogue_name AS bankName,
  b.bank_ifsc_code AS ifsc, CAST(b.recipient_id AS CHAR) AS recipientId`;

function recipientRegistration({ fullName, city, dateOfBirth }) {
  const name =
    typeof fullName === "string" ? fullName.normalize("NFKC").trim() : "";
  const place = typeof city === "string" ? city.normalize("NFKC").trim() : "";
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .'’-]{0,119}$/u.test(name)) {
    throw invalid(
      "Enter a valid recipient full name",
      "DMT_RECIPIENT_NAME_INVALID",
    );
  }
  if (!/^[\p{L}\p{M}\d][\p{L}\p{M}\d .,()'’-]{0,99}$/u.test(place)) {
    throw invalid("Enter a valid recipient city", "DMT_RECIPIENT_CITY_INVALID");
  }
  const birth =
    typeof dateOfBirth === "string" &&
    /^[1-9]\d{3}-\d{2}-\d{2}$/.test(dateOfBirth)
      ? new Date(dateOfBirth)
      : null;
  if (
    !birth ||
    !Number.isFinite(birth.valueOf()) ||
    birth.toISOString().slice(0, 10) !== dateOfBirth ||
    dateOfBirth > new Date().toISOString().slice(0, 10)
  ) {
    throw invalid(
      "Enter a valid recipient date of birth",
      "DMT_RECIPIENT_DOB_INVALID",
    );
  }
  return { fullName: name, city: place, dateOfBirth };
}

const registrationFields =
  "d.full_name AS fullName, d.city, DATE_FORMAT(d.date_of_birth, '%Y-%m-%d') AS dateOfBirth";

export function createDmtRecipientRepository({ transaction }) {
  return {
    async registerDmtRecipient({ userId, recipientNumber, ...details }) {
      payoutId(userId);
      const fingerprint = recipientNumberFingerprint(userId, recipientNumber);
      const { fullName, city, dateOfBirth } = recipientRegistration(details);
      return transaction(async (connection) => {
        // The existing bank-save path takes this same payer lock when creating numbers.
        const [[payer]] = await connection.execute(
          `SELECT id FROM users WHERE id=? AND role_id=2 AND status='active' FOR UPDATE`,
          [userId],
        );
        if (!payer) throw missing();
        const [[existing]] = await connection.execute(
          `SELECT CAST(r.id AS CHAR) AS id, ${registrationFields}
          FROM dmt_saved_recipient_numbers r LEFT JOIN dmt_saved_recipient_details d
            ON d.recipient_id=r.id AND d.payer_id=r.payer_id
          WHERE r.payer_id=? AND r.number_fingerprint=? FOR UPDATE`,
          [userId, fingerprint],
        );
        if (existing?.fullName) {
          if (
            existing.fullName !== fullName ||
            existing.city !== city ||
            existing.dateOfBirth !== dateOfBirth
          ) {
            throw conflict(
              "This number is already saved with different details",
              "DMT_RECIPIENT_ALREADY_REGISTERED",
            );
          }
          return existing.id;
        }
        let id = existing?.id;
        if (!id) {
          const [inserted] = await connection.execute(
            `INSERT INTO dmt_saved_recipient_numbers (payer_id,number_fingerprint)
            VALUES (?,?)`,
            [userId, fingerprint],
          );
          if (inserted.affectedRows !== 1)
            throw unavailable("Recipient could not be saved");
          const [[saved]] = await connection.execute(
            "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
          );
          id = saved.id;
        }
        const [inserted] = await connection.execute(
          `INSERT INTO dmt_saved_recipient_details
          (recipient_id,payer_id,full_name,city,date_of_birth) VALUES (?,?,?,?,?)`,
          [id, userId, fullName, city, dateOfBirth],
        );
        if (inserted.affectedRows !== 1)
          throw unavailable("Recipient details could not be saved");
        return id;
      });
    },

    async getDmtRecipient({
      userId,
      recipientNumber,
      recipientId,
      readOnly = false,
    }) {
      payoutId(userId);
      const byNumber = recipientId === undefined;
      const key = byNumber
        ? recipientNumberFingerprint(userId, recipientNumber)
        : payoutId(recipientId);
      return transaction(async (connection) => {
        const [[recipient]] = await connection.execute(
          `SELECT CAST(r.id AS CHAR) AS id, ${registrationFields} FROM dmt_saved_recipient_numbers r
          JOIN users u ON u.id=r.payer_id AND u.role_id=2 AND u.status='active'
          LEFT JOIN dmt_saved_recipient_details d ON d.recipient_id=r.id AND d.payer_id=r.payer_id
          WHERE r.payer_id=? AND ${byNumber ? "r.number_fingerprint" : "r.id"}=?`,
          [userId, key],
        );
        if (!recipient && !byNumber) throw missing();
        const verifiedBanks = [];
        const otherBanks = [];
        if (!recipient) return { recipientId: null, verifiedBanks, otherBanks };
        if (!readOnly)
          await recoverExpiredRecipientSubmissions(
            connection,
            userId,
            recipient.id,
          );
        const [rows] = await connection.execute(
          `SELECT ${destinationFields} FROM payout_beneficiaries b
          WHERE b.user_id=? AND b.recipient_id=? AND b.status='ACTIVE' ORDER BY b.id`,
          [userId, recipient.id],
        );
        for (const bank of rows) {
          const { id, masked_account_reference: maskedAccount } =
            safeBeneficiary(bank);
          if (!maskedAccount) continue;
          const choice = {
            id,
            maskedAccount,
            ...(bank.bankName ? { bankName: bank.bankName } : {}),
            ...(/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bank.ifsc)
              ? { ifsc: bank.ifsc }
              : {}),
          };
          const evidenceId =
            bank.verification_status === "VERIFIED" &&
            (await currentRecipientEvidence(connection, userId, bank));
          if (evidenceId) {
            const [[accepted]] = await connection.execute(
              `SELECT account_holder_name AS holder FROM dmt_verification_acceptances
              WHERE evidence_id=?`,
              [evidenceId],
            );
            verifiedBanks.push({
              ...choice,
              ...(accepted ? { accountHolderName: accepted.holder } : {}),
            });
            continue;
          }
          const [[attempt]] = await connection.execute(
            `SELECT CAST(a.id AS CHAR) AS id,
            CASE WHEN j.state='VERIFIED' THEN CASE
              WHEN c.declined_at IS NOT NULL THEN 'DECLINED'
              WHEN c.evidence_id IS NULL AND c.valid_until > UTC_TIMESTAMP(3) THEN 'AWAITING_ACCEPTANCE'
              ELSE 'EVIDENCE_UNAVAILABLE' END
            ELSE COALESCE(j.state,a.status) END AS status,
            c.account_holder_name AS holder,
            CAST(f.quoted_charge_paise AS CHAR) AS verificationChargePaise,
            f.waived_dev AS feeWaived,
            CAST(charged.quoted_charge_paise AS CHAR) AS chargedPaise
            FROM dmt_account_verification_attempts a LEFT JOIN dmt_verification_jobs j ON j.attempt_id=a.id
            LEFT JOIN dmt_verification_acceptances c ON c.attempt_id=a.id
            LEFT JOIN dmt_verification_fee_events f ON f.attempt_id=a.id AND f.kind='RESERVATION_PLANNED'
            LEFT JOIN dmt_verification_fee_events charged ON charged.attempt_id=a.id AND charged.kind='CHARGED'
            WHERE a.user_id=? AND a.beneficiary_id=? AND a.destination_fingerprint=?
            ORDER BY a.id DESC LIMIT 1`,
            [userId, id, verificationDestinationFingerprint(bank)],
          );
          otherBanks.push({
            ...choice,
            status:
              bank.verification_status === "VERIFIED"
                ? "EVIDENCE_UNAVAILABLE"
                : bank.verification_status,
            ...(bank.catalogueId
              ? { accountHolderName: bank.display_name }
              : {}),
            attempt: attempt
              ? {
                  id: attempt.id,
                  status: attempt.status,
                  ...(attempt.status === "AWAITING_ACCEPTANCE"
                    ? {
                        verifiedAccountHolderName: attempt.holder,
                        ...(attempt.verificationChargePaise !== null
                          ? {
                              verificationChargePaise:
                                attempt.verificationChargePaise,
                            }
                          : {}),
                        ...(attempt.feeWaived !== null
                          ? { feeWaived: Boolean(attempt.feeWaived) }
                          : {}),
                      }
                    : {}),
                  ...(attempt.chargedPaise !== null
                    ? { chargedPaise: attempt.chargedPaise }
                    : {}),
                }
              : null,
          });
        }
        const { id, ...details } = recipient;
        return {
          recipientId: id,
          ...(details.fullName ? { recipientDetails: details } : {}),
          verifiedBanks,
          otherBanks,
        };
      });
    },
  };
}
