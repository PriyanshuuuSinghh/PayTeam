import { randomUUID } from "node:crypto";
import { requireFinancialKyc } from "../../../kyc/financialEligibility.js";
import ApiError from "../../../../utils/ApiError.js";
import { resolveCustomerScheme } from "../../../scheme-management/schemeResolution.js";
import { resolvePublishedTransferPricing } from "../../../scheme-management/transferPricing.service.js";
import { parsePaise } from "../../money.js";
import { conflict, invalid, unavailable } from "../../payment.errors.js";
import { hashIdempotencyPayload } from "../../paymentIdempotency.js";
import { dmtNetAmount, payoutId, quoteCredentials } from "./payoutTerms.js";
import {
  currentRecipientEvidence,
  verificationDestinationFingerprint,
} from "../recipients/recipientAccess.js";

const missing = () =>
  new ApiError(404, "Saved recipient or bank not found", [], "NOT_FOUND");
const changed = () =>
  conflict("Payout preparation changed", "DMT_PREVIEW_CHANGED");
export const dmtPreviewModes = Object.freeze(["IMPS", "NEFT", "RTGS"]);
export const DMT_PREPARATION = "DMT_PREPARATION";
function preparationInput({
  userId,
  recipientId,
  beneficiaryId,
  amount,
  mode,
}) {
  payoutId(userId);
  payoutId(recipientId);
  payoutId(beneficiaryId);
  if (!dmtPreviewModes.includes(mode))
    throw invalid("Choose an available preview mode", "DMT_MODE_INVALID");
  return {
    userId,
    recipientId,
    beneficiaryId,
    mode,
    principal: parsePaise(amount),
  };
}

// One locked read of the authoritative inputs. Only use the returned context
// within this database transaction; the preview snapshot itself is not authority.
export async function readDmtPreparation(connection, input) {
  return readLockedPreparation(connection, preparationInput(input));
}

async function readLockedPreparation(
  connection,
  { userId, recipientId, beneficiaryId, principal, mode },
) {
  const canonicalAmount = `${principal / 100n}.${String(principal % 100n).padStart(2, "0")}`;
  const customer = await requireFinancialKyc(connection, userId);
  const { effectiveScheme } = await resolveCustomerScheme(userId, connection, {
    activeOnly: true,
    lock: true,
  });
  const [[bank]] = await connection.execute(
    `SELECT CAST(b.id AS CHAR) AS id, b.status, b.gateway, b.provider_beneficiary_reference,
          b.display_name, b.masked_account_reference, b.verification_status, b.created_at,
          CAST(b.recipient_id AS CHAR) AS recipientId FROM payout_beneficiaries b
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
  return {
    connection,
    customer,
    beneficiary: bank,
    effectiveScheme,
    evidenceId,
    price,
    charges,
    snapshot,
  };
}

export function createDmtPreviewRepository({ transaction }) {
  return {
    async previewDmtPayout(
      { userId, recipientId, beneficiaryId, amount, mode },
      review,
    ) {
      const parsed = preparationInput({
        userId,
        recipientId,
        beneficiaryId,
        amount,
        mode,
      });
      if (review) quoteCredentials(review.id, review.fingerprint);
      return transaction(async (connection) => {
        const { effectiveScheme, evidenceId, price, charges, snapshot } =
          await readLockedPreparation(connection, parsed);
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
