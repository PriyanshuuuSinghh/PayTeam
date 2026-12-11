import { randomUUID } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { conflict, invalid } from "../payment.errors.js";
import { assertIdempotencyPayloadMatches, hashIdempotencyPayload, validateIdempotencyKey } from "../paymentIdempotency.js";
import { digest, parseJson } from "../paymentPersistenceValues.js";
import { LOCAL_BANK_DESTINATION } from "./accountVerification.js";
import { DMT_PREPARATION } from "./dmtCustomer.js";
import { validateDmtDispatchDetails, encryptDmtDispatchDetails } from "./dmtDispatchDetails.js";
import {
  readPayoutEligibility, requirePayoutEligibility, recordPayoutEligibility,
  verifyEligibilityProof, grantPayoutEligibility, revokePayoutEligibility,
} from "./payoutEligibility.js";
import { lockMainWallet, payoutWrite, writePayoutWallet, payoutEvent } from "./payoutPersistence.js";
import { PAYOUT_SELECT } from "./payoutReceipt.repository.js";
import {
  payoutId, payoutPaise, quoteCredentials, payoutQuoteFingerprint,
  safeBeneficiary, currentPayoutTerms, checkPayoutVelocity,
} from "./payoutTerms.js";

export function createPayoutFundingRepository({ db, transaction, payoutPolicy, verifyPayoutClearingEvidence }) {
  return Object.freeze({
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
        if (
          payoutPolicy?.serviceCode === "DMT" &&
          !["WALLET", "DEVELOPMENT_TEST"].includes(fundingMode)
        ) {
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
    async confirmPayoutQuote({
      userId,
      quoteId,
      fingerprint,
      idempotencyKey,
      dispatchDetails,
    }) {
      payoutId(userId);
      quoteCredentials(quoteId, fingerprint);
      validateIdempotencyKey(idempotencyKey);
      const payloadHash = hashIdempotencyPayload({
        operation: "PAYOUT",
        quoteId,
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
          snapshot, fingerprint, expires_at <= UTC_TIMESTAMP(3) AS expired FROM payout_quotes
          WHERE id = ? AND user_id = CAST(? AS UNSIGNED) FOR SHARE`,
          [quoteId, userId],
        );
        if (!quote)
          throw new ApiError(404, "Payout quote not found", [], "NOT_FOUND");
        if (Number(quote.expired))
          throw conflict("Payout quote has expired", "PAYOUT_QUOTE_EXPIRED");
        const snapshot = parseJson(quote.snapshot);
        if (snapshot?.kind === DMT_PREPARATION)
          throw conflict(
            "Payout preparation cannot be executed",
            "PAYOUT_POLICY_BLOCKED",
          );
        if (
          !snapshot ||
          (payoutPolicy?.serviceCode === "DMT" &&
            snapshot.fundingMode !== undefined &&
            snapshot.fundingMode !== "WALLET") ||
          fingerprint !== quote.fingerprint ||
          payoutQuoteFingerprint(quoteId, snapshot) !== fingerprint ||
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
        const terms = await currentPayoutTerms(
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
        let encryptedDispatch = null;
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
            encryptedDispatch = details;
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
        const requestId = randomUUID();
        const [[beneficiary]] = await connection.execute(
          `SELECT gateway, masked_account_reference, verification_status FROM payout_beneficiaries
          WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED) FOR SHARE`,
          [quote.beneficiaryId, userId],
        );
        const [[availableQuote]] = await connection.execute(
          "SELECT 1 FROM payout_quotes WHERE id = ? AND expires_at > UTC_TIMESTAMP(3) FOR SHARE",
          [quoteId],
        );
        if (!availableQuote)
          throw conflict("Payout quote has expired", "PAYOUT_QUOTE_EXPIRED");
        await payoutWrite(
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
        const [[payout]] = await connection.execute(
          `${PAYOUT_SELECT} WHERE request_id = ?`,
          [requestId],
        );
        if (encryptedDispatch)
          await payoutWrite(
            connection,
            `INSERT INTO dmt_payout_dispatch_details
          (payout_id,user_id,encrypted_payload) VALUES (?,?,?)`,
            [
              payout.id,
              userId,
              encryptDmtDispatchDetails(payout.id, encryptedDispatch),
            ],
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
          [payout.id, digest(`${payout.request_id}:payout-submission`)],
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
  });
}
