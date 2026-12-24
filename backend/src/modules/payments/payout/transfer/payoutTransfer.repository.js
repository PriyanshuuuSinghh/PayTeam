import { insertDmtPayout } from "./dmtRequestId.js";
import { randomUUID } from "node:crypto";
import ApiError from "../../../../utils/ApiError.js";
import { conflict, invalid } from "../../payment.errors.js";
import {
  assertIdempotencyPayloadMatches,
  hashIdempotencyPayload,
  validateIdempotencyKey,
} from "../../paymentIdempotency.js";
import {
  payoutId,
  payoutPaise,
  quoteCredentials,
  payoutQuoteFingerprint,
  safeBeneficiary,
  currentPayoutTerms,
  checkPayoutVelocity,
} from "./payoutTerms.js";
import {
  readPayoutEligibility,
  requirePayoutEligibility,
  recordPayoutEligibility,
  verifyEligibilityProof,
  grantPayoutEligibility,
  revokePayoutEligibility,
} from "../financial/payoutEligibility.js";
import { readDmtPreparation, DMT_PREPARATION } from "./preview.repository.js";
import {
  validateDmtDispatchDetails,
  encryptDmtDispatchDetails,
} from "../dispatch/dmtDispatchDetails.js";
import {
  PAYOUT_SELECT,
  payoutWrite,
  lockMainWallet,
  writePayoutWallet,
  payoutEvent,
  fundedSubmissionKey,
} from "../financial/payoutPersistence.js";
import {
  paiseToDecimal,
  parseJson,
  digest,
} from "../../shared/paymentPersistence.js";

export function createPayoutTransferRepository({
  db,
  transaction,
  payoutPolicy,
  verifyPayoutClearingEvidence,
}) {
  return {
    async findIdempotentPayout(scope) {
      if (scope.operation !== "PAYOUT") return null;
      const [rows] = await db.execute(
        `${PAYOUT_SELECT} WHERE user_id = CAST(? AS UNSIGNED) AND idempotency_key = ?`,
        [payoutId(scope.userId), validateIdempotencyKey(scope.idempotencyKey)],
      );
      return rows[0] || null;
    },
    async findPayoutBeneficiary({ userId, beneficiaryId }) {
      return this.findBeneficiaryForUser({ userId, beneficiaryId });
    },
    async grantPayoutEligibility(input) {
      const proof = await verifyEligibilityProof(
        verifyPayoutClearingEvidence,
        input,
      );
      return transaction(async (connection) => {
        const balance = await lockMainWallet(connection, input.userId);
        const eligibility = await readPayoutEligibility(
          connection,
          input.userId,
          balance,
        );
        return grantPayoutEligibility(connection, eligibility, input, proof);
      });
    },
    async revokePayoutEligibility(input) {
      return transaction(async (connection) => {
        const balance = await lockMainWallet(connection, input.userId);
        const eligibility = await readPayoutEligibility(
          connection,
          input.userId,
          balance,
        );
        return revokePayoutEligibility(connection, eligibility, input);
      });
    },
    async issuePayoutQuote({
      userId,
      beneficiaryId,
      principalPaise,
      fundingMode = "WALLET",
    }) {
      payoutId(userId);
      payoutId(beneficiaryId);
      if (payoutPaise(principalPaise) === 0n)
        throw invalid("Payout principal must be positive");
      return transaction(async (connection) => {
        const terms = await currentPayoutTerms(
          connection,
          { userId, beneficiaryId, principalPaise },
          payoutPolicy,
        );
        if (payoutPolicy?.serviceCode === "DMT" && fundingMode !== "WALLET") {
          throw invalid("Invalid DMT funding mode");
        }
        const snapshot =
          payoutPolicy?.serviceCode === "DMT"
            ? { ...terms, fundingMode }
            : terms;
        const id = randomUUID();
        const fingerprint = payoutQuoteFingerprint(id, snapshot);
        await payoutWrite(
          connection,
          `INSERT INTO payout_quotes (id, user_id, beneficiary_id, scheme_id, scheme_version_id,
          snapshot, fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)))`,
          [
            id,
            userId,
            beneficiaryId,
            terms.schemeId,
            terms.schemeVersionId,
            JSON.stringify(snapshot),
            fingerprint,
            payoutPolicy.quoteTtlSeconds,
          ],
        );
        const [[{ expiresAt }]] = await connection.execute(
          `SELECT DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt
          FROM payout_quotes WHERE id = ?`,
          [id],
        );
        const { currency, feePaise, taxPaise, discountPaise, totalDebitPaise } =
          terms;
        return {
          id,
          fingerprint,
          expiresAt,
          beneficiaryId,
          currency,
          principalPaise: terms.principalPaise,
          ...(terms.enteredAmountPaise
            ? { enteredAmountPaise: terms.enteredAmountPaise }
            : {}),
          feePaise,
          taxPaise,
          discountPaise,
          totalDebitPaise,
          ...(terms.recipientId
            ? {
                fundingMode,
                verificationEvidenceId: terms.verificationEvidenceId,
                recipientId: terms.recipientId,
                transferMode: terms.transferMode,
              }
            : {}),
        };
      });
    },
    async payoutQuoteFundingMode({ userId, quoteId }) {
      payoutId(userId);
      if (typeof quoteId !== "string" || !/^[a-f0-9-]{36}$/.test(quoteId))
        throw invalid("Invalid payout quote ID");
      const [[row]] = await db.execute(
        `SELECT JSON_UNQUOTE(JSON_EXTRACT(snapshot, '$.fundingMode')) AS fundingMode
        FROM payout_quotes WHERE id=? AND user_id=CAST(? AS UNSIGNED)`,
        [quoteId, userId],
      );
      return row ? row.fundingMode || "WALLET" : null;
    },
    async confirmDmtPayout({
      userId,
      previewId,
      fingerprint,
      idempotencyKey,
      dispatchDetails,
    }) {
      if (payoutPolicy?.serviceCode !== "DMT")
        throw invalid("DMT payout policy required");
      return this.confirmPayoutQuote({
        userId,
        quoteId: previewId,
        fingerprint,
        idempotencyKey,
        dispatchDetails,
        fromPreview: true,
      });
    },
    async confirmPayoutQuote({
      userId,
      quoteId,
      fingerprint,
      idempotencyKey,
      dispatchDetails,
      fromPreview = false,
    }) {
      payoutId(userId);
      quoteCredentials(quoteId, fingerprint);
      validateIdempotencyKey(idempotencyKey);
      const payloadHash = hashIdempotencyPayload({
        operation: "PAYOUT",
        ...(fromPreview ? { previewId: quoteId } : { quoteId }),
        fingerprint,
      });
      return transaction(async (connection) => {
        // The wallet lock serializes replays, balance checks and velocity limits with all payout writes.
        const before = await lockMainWallet(connection, userId);
        const [[existing]] = await connection.execute(
          `${PAYOUT_SELECT} WHERE user_id = CAST(? AS UNSIGNED) AND idempotency_key = ?`,
          [userId, idempotencyKey],
        );
        if (existing) {
          assertIdempotencyPayloadMatches(existing, payloadHash);
          return { created: false, transaction: existing };
        }
        if (payoutPolicy?.serviceCode === "DMT") {
          const [[developmentKey]] = await connection.execute(
            `SELECT 1 FROM dmt_dev_unfunded_payouts
            WHERE user_id=CAST(? AS UNSIGNED) AND idempotency_key=?`,
            [userId, idempotencyKey],
          );
          if (developmentKey)
            throw conflict(
              "Payout request key belongs to another transfer",
              "IDEMPOTENCY_KEY_REUSED",
            );
        }
        const [[quote]] = await connection.execute(
          `SELECT CAST(beneficiary_id AS CHAR) AS beneficiaryId,
          CAST(scheme_id AS CHAR) AS schemeId, CAST(scheme_version_id AS CHAR) AS schemeVersionId,
          snapshot, fingerprint, confirmed_preview_id AS confirmedPreviewId, expires_at <= UTC_TIMESTAMP(3) AS expired FROM payout_quotes
          WHERE id = ? AND user_id = CAST(? AS UNSIGNED) FOR SHARE`,
          [quoteId, userId],
        );
        if (!quote)
          throw new ApiError(
            404,
            fromPreview ? "Payout preview not found" : "Payout quote not found",
            [],
            "NOT_FOUND",
          );
        if (Number(quote.expired))
          throw conflict(
            fromPreview
              ? "Payout preview has expired"
              : "Payout quote has expired",
            fromPreview ? "DMT_PREVIEW_EXPIRED" : "PAYOUT_QUOTE_EXPIRED",
          );
        let snapshot = parseJson(quote.snapshot);
        let terms;
        let lockedBeneficiary;
        if (fromPreview) {
          const previewId = quoteId;
          if (
            payoutPolicy?.serviceCode !== "DMT" ||
            snapshot?.kind !== DMT_PREPARATION ||
            snapshot.confirmationVersion !== 2 ||
            snapshot.mode !== payoutPolicy.mode ||
            snapshot.userId !== userId ||
            snapshot.beneficiaryId !== quote.beneficiaryId ||
            snapshot.schemeId !== quote.schemeId ||
            snapshot.schemeVersionId !== quote.schemeVersionId ||
            quote.fingerprint !== fingerprint ||
            hashIdempotencyPayload({ id: previewId, snapshot }) !== fingerprint
          ) {
            throw conflict("Payout preparation changed", "DMT_PREVIEW_CHANGED");
          }
          const [[alreadyConfirmed]] = await connection.execute(
            "SELECT 1 FROM payout_quotes WHERE confirmed_preview_id=? FOR SHARE",
            [previewId],
          );
          if (alreadyConfirmed)
            throw conflict("Payout preview already used", "PAYOUT_QUOTE_USED");
          // Recheck the exact displayed preparation on the SAME connection and locks.
          const entered = payoutPaise(snapshot.enteredAmountPaise);
          const preparation = await readDmtPreparation(connection, {
            userId,
            recipientId: snapshot.recipientId,
            beneficiaryId: quote.beneficiaryId,
            amount: paiseToDecimal(entered),
            mode: snapshot.mode,
          });
          // The original quote row is already locked. Recompute its full
          // fingerprint from current evidence and current published pricing.
          if (
            hashIdempotencyPayload({
              id: previewId,
              snapshot: preparation.snapshot,
            }) !== fingerprint
          )
            throw conflict("Payout preparation changed", "DMT_PREVIEW_CHANGED");
          const preview = {
            ...preparation.charges,
            verificationEvidenceId: preparation.evidenceId,
          };
          terms = await currentPayoutTerms(
            connection,
            {
              userId,
              beneficiaryId: quote.beneficiaryId,
              principalPaise: preview.enteredAmountPaise,
            },
            payoutPolicy,
            preparation,
          );
          lockedBeneficiary = preparation.beneficiary;
          if (
            terms.recipientId !== snapshot.recipientId ||
            terms.transferMode !== snapshot.mode ||
            terms.schemeId !== snapshot.schemeId ||
            terms.schemeVersionId !== snapshot.schemeVersionId ||
            terms.operatorId !== snapshot.operatorId ||
            terms.verificationEvidenceId !== preview.verificationEvidenceId ||
            terms.principalPaise !== preview.transferAmountPaise ||
            terms.enteredAmountPaise !== preview.enteredAmountPaise ||
            terms.totalDebitPaise !== preview.enteredAmountPaise ||
            BigInt(terms.feePaise) !==
              BigInt(preview.slabChargePaise) +
                BigInt(preview.instantChargePaise) ||
            terms.taxPaise !== "0" ||
            terms.discountPaise !== "0"
          ) {
            throw conflict("Payout preparation changed", "DMT_PREVIEW_CHANGED");
          }
          // Final financial snapshot is an internal audit record, not a second API operation.
          snapshot = { ...terms, fundingMode: "WALLET" };
          quoteId = randomUUID();
          const [created] = await connection.execute(
            `INSERT INTO payout_quotes
            (id,user_id,beneficiary_id,scheme_id,scheme_version_id,snapshot,fingerprint,created_at,expires_at,confirmed_preview_id)
            SELECT ?,user_id,beneficiary_id,scheme_id,scheme_version_id,?,?,UTC_TIMESTAMP(3),expires_at,id
            FROM payout_quotes WHERE id=? AND expires_at>UTC_TIMESTAMP(3)`,
            [
              quoteId,
              JSON.stringify(snapshot),
              payoutQuoteFingerprint(quoteId, snapshot),
              previewId,
            ],
          );
          if (created.affectedRows !== 1)
            throw conflict("Payout preparation expired", "DMT_PREVIEW_EXPIRED");
        }
        if (
          !fromPreview &&
          (snapshot?.kind === DMT_PREPARATION || quote.confirmedPreviewId)
        )
          throw conflict(
            "Payout preparation cannot be executed",
            "PAYOUT_POLICY_BLOCKED",
          );
        if (
          !snapshot ||
          (payoutPolicy?.serviceCode === "DMT" &&
            snapshot.fundingMode !== "WALLET") ||
          (!fromPreview &&
            (fingerprint !== quote.fingerprint ||
              payoutQuoteFingerprint(quoteId, snapshot) !== fingerprint)) ||
          snapshot.schemeId !== quote.schemeId ||
          snapshot.schemeVersionId !== quote.schemeVersionId
        ) {
          throw conflict("Payout quote changed", "PAYOUT_QUOTE_CHANGED");
        }
        const [[used]] = await connection.execute(
          "SELECT 1 FROM payouts WHERE quote_id = ?",
          [quoteId],
        );
        if (used)
          throw conflict("Payout quote already used", "PAYOUT_QUOTE_USED");
        const [[developmentUsed]] = await connection.execute(
          "SELECT 1 FROM dmt_dev_unfunded_payouts WHERE quote_id = ?",
          [quoteId],
        );
        if (developmentUsed)
          throw conflict(
            "Payout quote already used by a development transaction",
            "PAYOUT_QUOTE_USED",
          );
        if (payoutPolicy?.serviceCode === "DMT") {
          try {
            await connection.execute(
              `INSERT INTO dmt_payout_request_claims (user_id,idempotency_key,quote_id,funding_mode)
              VALUES (?,?,?,'WALLET')`,
              [userId, idempotencyKey, quoteId],
            );
          } catch (error) {
            if (error?.code === "ER_DUP_ENTRY")
              throw conflict(
                "Payout request key belongs to another transfer",
                "IDEMPOTENCY_KEY_REUSED",
              );
            throw error;
          }
        }
        if (
          payoutPolicy.serviceCode === "DMT" &&
          !snapshot.enteredAmountPaise
        ) {
          throw conflict("Payout quote changed", "PAYOUT_QUOTE_CHANGED");
        }
        terms ??= await currentPayoutTerms(
          connection,
          {
            userId,
            beneficiaryId: quote.beneficiaryId,
            principalPaise:
              snapshot.enteredAmountPaise ?? snapshot.principalPaise,
          },
          payoutPolicy,
        );
        const { fundingMode: _fundingMode, ...pricedSnapshot } = snapshot;
        if (
          hashIdempotencyPayload(terms) !==
          hashIdempotencyPayload(pricedSnapshot)
        )
          throw conflict("Payout quote changed", "PAYOUT_QUOTE_CHANGED");
        let validatedDispatch = null;
        if (terms.recipientId && terms.transferMode) {
          const [[recipient]] = await connection.execute(
            `SELECT number_fingerprint FROM dmt_saved_recipient_numbers
            WHERE id=CAST(? AS UNSIGNED) AND payer_id=CAST(? AS UNSIGNED) FOR SHARE`,
            [terms.recipientId, userId],
          );
          if (!recipient || !dispatchDetails || !terms.transferMode)
            throw invalid("DMT dispatch details are required");
          try {
            const details = validateDmtDispatchDetails({
              payerId: userId,
              numberFingerprint: recipient.number_fingerprint,
              ...dispatchDetails,
            });
            validatedDispatch = details;
          } catch {
            throw invalid(
              "DMT recipient contact or location does not match the saved recipient",
            );
          }
        }
        const amount = payoutPaise(terms.totalDebitPaise);
        await checkPayoutVelocity(
          connection,
          userId,
          payoutPaise(terms.enteredAmountPaise ?? terms.principalPaise),
          payoutPolicy,
        );
        if (before < amount)
          throw conflict(
            "Insufficient main wallet balance",
            "PAYOUT_INSUFFICIENT_FUNDS",
          );
        const eligibility = await readPayoutEligibility(
          connection,
          userId,
          before,
        );
        requirePayoutEligibility(eligibility);
        if (eligibility.available < amount)
          throw conflict(
            "Insufficient proven withdrawable funds",
            "PAYOUT_ELIGIBILITY_INSUFFICIENT",
          );
        const beneficiary =
          lockedBeneficiary ??
          (
            await connection.execute(
              `SELECT gateway, masked_account_reference, verification_status FROM payout_beneficiaries
          WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED) FOR SHARE`,
              [quote.beneficiaryId, userId],
            )
          )[0][0];
        const [[availableQuote]] = await connection.execute(
          "SELECT 1 FROM payout_quotes WHERE id = ? AND expires_at > UTC_TIMESTAMP(3) FOR SHARE",
          [quoteId],
        );
        if (!availableQuote)
          throw conflict("Payout quote has expired", "PAYOUT_QUOTE_EXPIRED");
        const insert = (requestId) => payoutWrite(
          connection,
          `INSERT INTO payouts (request_id, user_id, beneficiary_id, idempotency_key,
          idempotency_payload_hash, amount_paise, currency, quote_id, total_debit_paise, beneficiary_gateway, beneficiary_masked_reference, beneficiary_verification_status)
          VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?)`,
          [
            requestId,
            userId,
            quote.beneficiaryId,
            idempotencyKey,
            payloadHash,
            terms.principalPaise,
            quoteId,
            terms.totalDebitPaise,
            beneficiary.gateway,
            safeBeneficiary(beneficiary).masked_account_reference,
            beneficiary.verification_status,
          ],
        );
        const requestId = validatedDispatch
          ? await insertDmtPayout(insert)
          : randomUUID();
        if (!validatedDispatch) await insert(requestId);
        const [[payout]] = await connection.execute(
          `${PAYOUT_SELECT} WHERE request_id = ?`,
          [requestId],
        );
        const payload =
          validatedDispatch &&
          encryptDmtDispatchDetails(payout.id, validatedDispatch);
        if (payload)
          await payoutWrite(
            connection,
            `INSERT INTO dmt_payout_dispatch_details
          (payout_id,user_id,encrypted_payload) VALUES (?,?,?)`,
            [payout.id, userId, payload],
          );
        const debitId = await writePayoutWallet(
          connection,
          payout,
          before,
          before - amount,
          amount,
        );
        await recordPayoutEligibility(connection, {
          userId,
          kind: "PAYOUT_HOLD",
          entryId: debitId,
          delta: -amount,
        });
        await payoutWrite(
          connection,
          `INSERT INTO payout_reservations (payout_id, user_id, amount_paise, debit_entry_id)
          VALUES (?, ?, ?, ?)`,
          [payout.id, userId, amount.toString(), debitId],
        );
        await payoutWrite(
          connection,
          `INSERT INTO payout_dispatch_outbox (payout_id, submission_key) VALUES (?, ?)`,
          [
            payout.id,
            payload
              ? fundedSubmissionKey(payout, snapshot, debitId, payload)
              : digest(`${payout.request_id}:payout-submission`),
          ],
        );
        await payoutEvent(
          connection,
          payout.id,
          null,
          "PENDING",
          "FUNDS_RESERVED",
        );
        return { created: true, fundsSecured: true, transaction: payout };
      });
    },
  };
}
