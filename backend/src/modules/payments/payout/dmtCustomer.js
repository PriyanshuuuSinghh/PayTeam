import { randomUUID } from "node:crypto";
import { requireFinancialKyc } from "../../kyc/financialEligibility.js";
import ApiError from "../../../utils/ApiError.js";
import { resolveCustomerScheme } from "../../scheme-management/schemeResolution.js";
import { resolvePublishedTransferPricing } from "../../scheme-management/transferPricing.service.js";
import { parsePaise } from "../money.js";
import { conflict, invalid, unavailable } from "../payment.errors.js";
import { hashIdempotencyPayload } from "../paymentIdempotency.js";
import {
  dmtNetAmount,
  payoutId,
  quoteCredentials,
  safeBeneficiary,
} from "./payoutTerms.js";
import {
  currentRecipientEvidence,
  recipientNumberFingerprint,
  verificationDestinationFingerprint,
} from "./recipientAccess.js";
import { recoverExpiredRecipientSubmissions } from "./accountVerificationWorkflow.js";
import {
  decryptAccountNumber,
  fingerprintPayoutBankDestination,
} from "../../kyc/bank-details/bankAccountEncryption.js";

const missing = () =>
  new ApiError(404, "Saved recipient or bank not found", [], "NOT_FOUND");
const changed = () =>
  conflict("Payout preparation changed", "DMT_PREVIEW_CHANGED");
export const dmtPreviewModes = Object.freeze(["IMPS", "NEFT", "RTGS"]);
export const DMT_PREPARATION = "DMT_PREPARATION";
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

export function createDmtCustomerRepository({ transaction }) {
  return {
    async archiveUnknownBank({ userId, recipientId, beneficiaryId }) {
      payoutId(userId);
      payoutId(recipientId);
      payoutId(beneficiaryId);
      return transaction(async (connection) => {
        const [[bank]] = await connection.execute(
          `SELECT b.status,b.verification_status,b.gateway
          FROM payout_beneficiaries b JOIN dmt_saved_recipient_numbers r
            ON r.id=b.recipient_id AND r.payer_id=b.user_id
          WHERE b.id=? AND b.user_id=? AND b.recipient_id=? FOR UPDATE`,
          [beneficiaryId, userId, recipientId],
        );
        if (!bank) throw missing();
        if (
          bank.status !== "ACTIVE" ||
          bank.verification_status !== "NOT_VERIFIED" ||
          bank.gateway !== "PAYTEAM_LOCAL_BANK"
        ) {
          throw conflict(
            "This bank cannot be removed",
            "DMT_BANK_REMOVE_UNAVAILABLE",
          );
        }
        const [[latest]] = await connection.execute(
          `SELECT j.state FROM dmt_account_verification_attempts a
          JOIN dmt_verification_jobs j ON j.attempt_id=a.id
          WHERE a.user_id=? AND a.beneficiary_id=? ORDER BY a.id DESC LIMIT 1 FOR UPDATE`,
          [userId, beneficiaryId],
        );
        if (latest?.state !== "UNKNOWN") {
          throw conflict(
            "Only a bank with an uncertain verification can be removed",
            "DMT_BANK_REMOVE_UNAVAILABLE",
          );
        }
        const [[used]] = await connection.execute(
          `SELECT 1 AS used FROM payouts WHERE user_id=? AND beneficiary_id=? LIMIT 1`,
          [userId, beneficiaryId],
        );
        const [[testUsed]] = await connection.execute(
          `SELECT 1 AS used FROM dmt_dev_unfunded_payouts
          WHERE user_id=? AND beneficiary_id=? LIMIT 1`,
          [userId, beneficiaryId],
        );
        if (used || testUsed)
          throw conflict(
            "This bank has payout history and cannot be removed",
            "DMT_BANK_REMOVE_UNAVAILABLE",
          );
        const [updated] = await connection.execute(
          `UPDATE payout_beneficiaries SET status='INACTIVE'
          WHERE id=? AND user_id=? AND recipient_id=? AND status='ACTIVE' AND verification_status='NOT_VERIFIED'`,
          [beneficiaryId, userId, recipientId],
        );
        if (updated.affectedRows !== 1)
          throw conflict("Bank status changed", "DMT_BANK_REMOVE_UNAVAILABLE");
        return { archived: true };
      });
    },
    async getVerifiedBankDestination({ userId, recipientId, beneficiaryId }) {
      payoutId(userId);
      payoutId(recipientId);
      payoutId(beneficiaryId);
      return transaction(async (connection) => {
        const [[bank]] = await connection.execute(
          `SELECT ${destinationFields}, b.bank_account_ciphertext,
          b.bank_catalogue_name, b.bank_catalogue_id, b.bank_ifsc_code
          FROM payout_beneficiaries b JOIN dmt_saved_recipient_numbers r
            ON r.id=b.recipient_id AND r.payer_id=b.user_id
          JOIN users u ON u.id=b.user_id AND u.role_id=2 AND u.status='active'
          WHERE b.id=? AND b.user_id=? AND b.recipient_id=? AND b.status='ACTIVE' AND b.gateway='PAYTEAM_LOCAL_BANK'
          FOR SHARE`,
          [beneficiaryId, userId, recipientId],
        );
        if (!bank || bank.verification_status !== "VERIFIED") throw missing();
        const evidenceId = await currentRecipientEvidence(
          connection,
          userId,
          bank,
          { lock: true },
        );
        if (!evidenceId) throw missing();
        const [[accepted]] = await connection.execute(
          `SELECT account_holder_name AS holder
          FROM dmt_verification_acceptances WHERE evidence_id=?`,
          [evidenceId],
        );
        if (!accepted?.holder)
          throw unavailable("Verified bank details are unavailable");
        let accountNumber;
        try {
          accountNumber = decryptAccountNumber(bank.bank_account_ciphertext);
          const catalogue =
            bank.bank_catalogue_id == null
              ? undefined
              : {
                  id: bank.bank_catalogue_id,
                  name: bank.bank_catalogue_name,
                  holder: bank.display_name,
                };
          if (
            fingerprintPayoutBankDestination(
              userId,
              recipientId,
              bank.bank_ifsc_code,
              accountNumber,
              catalogue,
            ) !== bank.provider_beneficiary_reference ||
            bank.masked_account_reference !==
              `ending in ${accountNumber.slice(-4)}`
          )
            throw Error();
        } catch {
          throw unavailable("Verified bank details are unavailable");
        }
        return {
          beneficiaryId,
          bankName: bank.bank_catalogue_name,
          ifsc: bank.bank_ifsc_code,
          accountNumber,
          accountHolderName: accepted.holder,
          evidenceId,
        };
      });
    },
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

    async getDmtRecipient({ userId, recipientNumber, recipientId, readOnly = false }) {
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
        if (!readOnly) await recoverExpiredRecipientSubmissions(connection, userId, recipient.id);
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

    async previewDmtPayout(
      { userId, recipientId, beneficiaryId, amount, mode },
      review,
    ) {
      payoutId(userId);
      payoutId(recipientId);
      payoutId(beneficiaryId);
      if (!dmtPreviewModes.includes(mode))
        throw invalid("Choose an available preview mode", "DMT_MODE_INVALID");
      const principal = parsePaise(amount);
      const canonicalAmount = `${principal / 100n}.${String(principal % 100n).padStart(2, "0")}`;
      if (review) quoteCredentials(review.id, review.fingerprint);
      return transaction(async (connection) => {
        await requireFinancialKyc(connection, userId);
        const { effectiveScheme } = await resolveCustomerScheme(
          userId,
          connection,
          { activeOnly: true, lock: true },
        );
        const [[bank]] = await connection.execute(
          `SELECT ${destinationFields} FROM payout_beneficiaries b
          WHERE b.user_id=? AND b.recipient_id=? AND b.id=? AND b.status='ACTIVE' FOR SHARE`,
          [userId, recipientId, beneficiaryId],
        );
        if (!bank) throw missing();
        const evidenceId =
          bank.verification_status === "VERIFIED" &&
          (await currentRecipientEvidence(connection, userId, bank, {
            lock: true,
          }));
        if (!evidenceId) {
          throw new ApiError(
            409,
            "Current bank verification is required",
            [],
            "DMT_BANK_UNVERIFIED",
          );
        }
        const price = await resolvePublishedTransferPricing(
          connection,
          effectiveScheme.id,
          {
            service: "DMT",
            principal: canonicalAmount,
            instant: true,
          },
          { lock: true, reportInactive: true },
        );
        const publishedCharges =
          BigInt(price.chargePaise) + BigInt(price.instantChargePaise);
        const transferAmount = dmtNetAmount(principal, publishedCharges);
        const charges = {
          beneficiaryId,
          mode,
          schemeVersion: price.versionNumber,
          currency: price.currency,
          enteredAmountPaise: price.principalPaise,
          transferAmountPaise: transferAmount.toString(),
          slabChargePaise: price.chargePaise,
          instantChargePaise: price.instantChargePaise,
          previewTotalPaise: price.principalPaise,
        };
        const snapshot = {
          kind: DMT_PREPARATION,
          confirmationVersion: 2,
          userId,
          recipientId,
          evidenceId,
          destinationFingerprint: verificationDestinationFingerprint(bank),
          schemeId: effectiveScheme.id,
          schemeVersionId: price.versionId,
          operatorId: price.operatorId,
          ...charges,
        };
        const id = review?.id ?? randomUUID();
        const fingerprint = hashIdempotencyPayload({ id, snapshot });
        if (review) {
          const [[stored]] = await connection.execute(
            `SELECT fingerprint, expires_at <= UTC_TIMESTAMP(3) AS expired,
            DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt FROM payout_quotes
            WHERE id=? AND user_id=? AND beneficiary_id=? AND JSON_UNQUOTE(JSON_EXTRACT(snapshot,'$.kind'))=?
            FOR SHARE`,
            [id, userId, beneficiaryId, DMT_PREPARATION],
          );
          if (!stored) throw missing();
          if (Number(stored.expired))
            throw conflict("Payout preparation expired", "DMT_PREVIEW_EXPIRED");
          if (
            stored.fingerprint !== fingerprint ||
            review.fingerprint !== fingerprint
          )
            throw changed();
          return {
            id,
            fingerprint,
            expiresAt: stored.expiresAt,
            verificationEvidenceId: evidenceId,
            ...charges,
            previewOnly: true,
          };
        }
        const [result] = await connection.execute(
          `INSERT INTO payout_quotes
          (id,user_id,beneficiary_id,scheme_id,scheme_version_id,snapshot,fingerprint,created_at,expires_at)
          VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP(3),TIMESTAMPADD(SECOND,300,UTC_TIMESTAMP(3)))`,
          [
            id,
            userId,
            beneficiaryId,
            effectiveScheme.id,
            price.versionId,
            JSON.stringify(snapshot),
            fingerprint,
          ],
        );
        if (result.affectedRows !== 1)
          throw unavailable("Payout preparation could not be stored");
        const [[{ expiresAt }]] = await connection.execute(
          `SELECT DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt
          FROM payout_quotes WHERE id=?`,
          [id],
        );
        return {
          id,
          fingerprint,
          expiresAt,
          verificationEvidenceId: evidenceId,
          ...charges,
          previewOnly: true,
        };
      });
    },
  };
}
