import ApiError from "../../../../utils/ApiError.js";
import { invalid } from "../../payment.errors.js";
import { payoutId, safeBeneficiary } from "../transfer/payoutTerms.js";
import { LOCAL_BANK_DESTINATION } from "./verification/accountVerification.js";
import { payoutWrite } from "../financial/payoutPersistence.js";

export function createPayoutBeneficiaryRepository({ db, transaction }) {
  return {
    async listBeneficiaries({ userId }) {
      const [rows] = await db.execute(
        `SELECT CAST(b.id AS CHAR) AS id, b.display_name, b.masked_account_reference, b.verification_status, b.status
        FROM payout_beneficiaries b JOIN users u ON u.id=b.user_id AND u.status='active' AND u.role_id=2
        WHERE b.user_id = CAST(? AS UNSIGNED) AND b.status='ACTIVE' AND b.recipient_id IS NULL ORDER BY b.id DESC`,
        [payoutId(userId)],
      );
      return rows.map(safeBeneficiary);
    },
    async findBeneficiaryForUser({ userId, beneficiaryId }) {
      const [[row]] = await db.execute(
        `SELECT CAST(id AS CHAR) AS id, display_name, masked_account_reference, verification_status, status
        FROM payout_beneficiaries WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED)`,
        [payoutId(beneficiaryId), payoutId(userId)],
      );
      return safeBeneficiary(row);
    },
    async recordBeneficiaryVerification({
      userId,
      beneficiaryId,
      normalizedResult,
    }) {
      const status = normalizedResult?.status;
      if (!["PENDING", "VERIFIED", "FAILED", "UNKNOWN"].includes(status))
        throw invalid(
          "Provider returned an invalid beneficiary verification status",
        );
      const [result] = await db.execute(
        `UPDATE payout_beneficiaries SET verification_status = ?
        WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED) AND recipient_id IS NULL AND gateway <> ?`,
        [
          status,
          payoutId(beneficiaryId),
          payoutId(userId),
          LOCAL_BANK_DESTINATION,
        ],
      );
      return result.affectedRows
        ? this.findBeneficiaryForUser({ userId, beneficiaryId })
        : null;
    },
    async verifyBeneficiary(args) {
      return this.recordBeneficiaryVerification(args);
    },
    async createBeneficiary({ userId, normalized }) {
      if (
        !normalized ||
        typeof normalized.providerReference !== "string" ||
        !normalized.providerReference ||
        normalized.providerReference.length > 255
      )
        throw invalid("Provider beneficiary reference is invalid");
      const gateway =
        typeof normalized.gateway === "string"
          ? normalized.gateway
          : "UNCONFIGURED";
      const verification = [
        "NOT_VERIFIED",
        "PENDING",
        "VERIFIED",
        "FAILED",
        "UNKNOWN",
      ].includes(normalized.verificationStatus)
        ? normalized.verificationStatus
        : "UNKNOWN";
      const safe = safeBeneficiary({
        display_name: normalized.displayName,
        masked_account_reference: normalized.maskedAccountReference,
      });
      return transaction(async (connection) => {
        await payoutWrite(
          connection,
          `INSERT INTO payout_beneficiaries (user_id, gateway, provider_beneficiary_reference,
          display_name, masked_account_reference, verification_status) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            payoutId(userId),
            gateway,
            normalized.providerReference,
            safe.display_name,
            safe.masked_account_reference,
            verification,
          ],
        );
        const [[{ id }]] = await connection.execute(
          "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
        );
        return {
          id,
          display_name: safe.display_name,
          masked_account_reference: safe.masked_account_reference,
          verification_status: verification,
          status: "ACTIVE",
        };
      });
    },
  };
}
