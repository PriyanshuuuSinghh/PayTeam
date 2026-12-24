import ApiError from "../../../../utils/ApiError.js";
import { conflict, unavailable } from "../../payment.errors.js";
import { payoutId } from "../transfer/payoutTerms.js";
import { currentRecipientEvidence } from "../recipients/recipientAccess.js";
import {
  decryptAccountNumber,
  fingerprintPayoutBankDestination,
} from "../../../kyc/bank-details/bankAccountEncryption.js";

const missing = () =>
  new ApiError(404, "Saved recipient or bank not found", [], "NOT_FOUND");
const destinationFields = `CAST(b.id AS CHAR) AS id, b.display_name, b.masked_account_reference, b.verification_status,
  b.status, b.gateway, b.provider_beneficiary_reference, b.bank_catalogue_id AS catalogueId, b.bank_catalogue_name AS bankName,
  b.bank_ifsc_code AS ifsc, CAST(b.recipient_id AS CHAR) AS recipientId`;

export function createDmtBeneficiaryRepository({ transaction }) {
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
  };
}
