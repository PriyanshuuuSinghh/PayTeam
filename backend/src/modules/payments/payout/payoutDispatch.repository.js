import { randomUUID } from "node:crypto";
import { decryptAccountNumber } from "../../kyc/bank-details/bankAccountEncryption.js";
import { unavailable, conflict, invalid } from "../payment.errors.js";
import { paiseToDecimal, parseJson, storedPaise } from "../paymentPersistenceValues.js";
import { decryptDmtDispatchDetails } from "./dmtDispatchDetails.js";
import { readPayoutEligibility, requirePayoutEligibility } from "./payoutEligibility.js";
import {
  payoutWrite, lockMainWallet, payoutEvent, lockPayoutDispatch, savePayoutStatus, finalizePayout,
} from "./payoutPersistence.js";
import { payoutId } from "./payoutTerms.js";
import { currentRecipientEvidence } from "./recipientAccess.js";

export function createPayoutDispatchRepository({ db, transaction }) {
  return Object.freeze({
    async claimPayoutDispatch(requestId) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (
          payout.status !== "PENDING" ||
          dispatch.submission_started_at ||
          !(
            dispatch.state === "READY" ||
            (dispatch.state === "LEASED" && dispatch.expired)
          )
        )
          return null;
        const leaseToken = randomUUID();
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state = 'LEASED', lease_token = ?,
          lease_until = UTC_TIMESTAMP(3) + INTERVAL 30 SECOND WHERE payout_id = CAST(? AS UNSIGNED) AND submission_started_at IS NULL
          AND (state = 'READY' OR (state = 'LEASED' AND lease_until <= UTC_TIMESTAMP(3)))`,
          [leaseToken, payout.id],
        );
        await payoutEvent(
          connection,
          payout.id,
          payout.status,
          payout.status,
          "DISPATCH_LEASED",
        );
        return { leaseToken };
      });
    },
    async beginPayoutSubmission(requestId, leaseToken) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (
          payout.status !== "PENDING" ||
          dispatch.state !== "LEASED" ||
          dispatch.expired ||
          !leaseToken ||
          dispatch.lease_token !== leaseToken
        )
          return null;
        const balance = await lockMainWallet(connection, payout.user_id);
        const eligibility = await readPayoutEligibility(
          connection,
          payout.user_id,
          balance,
        );
        requirePayoutEligibility(eligibility);
        const [[reservation]] = await connection.execute(
          `SELECT CAST(debit_entry_id AS CHAR) AS debit_entry_id
          FROM payout_reservations WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'HELD' FOR SHARE`,
          [payout.id],
        );
        if (
          !reservation ||
          eligibility.heldByDebit.get(reservation.debit_entry_id) !==
            BigInt(payout.total_debit_paise ?? payout.amount_paise)
        ) {
          throw conflict(
            "Reservation has no proven eligibility debit",
            "PAYOUT_ELIGIBILITY_INCOMPLETE",
          );
        }
        const [[dmtDetails]] = await connection.execute(
          `SELECT 1 FROM dmt_payout_dispatch_details
          WHERE payout_id=CAST(? AS UNSIGNED)`,
          [payout.id],
        );
        if (dmtDetails) {
          const [[quote]] = await connection.execute(
            `SELECT snapshot FROM payout_quotes WHERE id=?`,
            [payout.quote_id],
          );
          const snapshot = parseJson(quote?.snapshot);
          const [[bank]] = await connection.execute(
            `SELECT b.*, CAST(b.recipient_id AS CHAR) AS recipientId
            FROM payout_beneficiaries b WHERE b.id=CAST(? AS UNSIGNED) AND b.user_id=CAST(? AS UNSIGNED) FOR SHARE`,
            [payout.beneficiary_id, payout.user_id],
          );
          const evidenceId =
            bank &&
            (await currentRecipientEvidence(connection, payout.user_id, bank, {
              lock: true,
            }));
          if (
            !evidenceId ||
            evidenceId !== snapshot?.verificationEvidenceId ||
            bank.recipientId !== snapshot.recipientId ||
            bank.verification_status !== "VERIFIED"
          ) {
            throw conflict(
              "DMT bank verification changed before submission",
              "DMT_BANK_UNVERIFIED",
            );
          }
        }
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state = 'SUBMITTING', submission_started_at = UTC_TIMESTAMP(3)
          WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'LEASED' AND lease_token = ? AND lease_until > UTC_TIMESTAMP(3)
          AND submission_started_at IS NULL`,
          [payout.id, leaseToken],
        );
        await payoutEvent(
          connection,
          payout.id,
          payout.status,
          payout.status,
          "SUBMISSION_MAY_HAVE_STARTED",
        );
        // Return the submission key only after the transaction commits the marker.
        return { submissionKey: dispatch.submission_key };
      });
    },
    async markPayoutSubmissionUnknown(requestId, leaseToken = null) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (payout.status === "UNKNOWN" && dispatch.state === "UNCERTAIN")
          return payout;
        if (
          payout.status !== "PENDING" ||
          dispatch.state !== "SUBMITTING" ||
          !(leaseToken === null
            ? dispatch.expired
            : dispatch.lease_token === leaseToken)
        )
          return null;
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state = 'UNCERTAIN', lease_token = NULL, lease_until = NULL
          WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'SUBMITTING'`,
          [payout.id],
        );
        return savePayoutStatus(
          connection,
          payout,
          "UNKNOWN",
          "SUBMISSION_UNCERTAIN",
        );
      });
    },
    async markDmtPayoutPending(
      requestId,
      leaseToken,
      providerReference = null,
    ) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (dispatch.state === "UNCERTAIN" && payout.status === "PENDING")
          return payout;
        if (
          payout.status !== "PENDING" ||
          dispatch.state !== "SUBMITTING" ||
          dispatch.lease_token !== leaseToken
        )
          return null;
        if (providerReference !== null) {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(providerReference))
            throw invalid("Invalid provider payout reference");
          await payoutWrite(
            connection,
            `UPDATE payouts SET provider_reference=? WHERE id=CAST(? AS UNSIGNED)`,
            [providerReference, payout.id],
          );
        }
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state='UNCERTAIN', lease_token=NULL, lease_until=NULL
          WHERE payout_id=CAST(? AS UNSIGNED) AND state='SUBMITTING'`,
          [payout.id],
        );
        await payoutEvent(
          connection,
          payout.id,
          "PENDING",
          "PENDING",
          "PROVIDER_ACCEPTED_PENDING",
        );
        return payout;
      });
    },
    async getDmtPayoutCommand(requestId) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (
          payout.status !== "PENDING" ||
          !["LEASED", "SUBMITTING"].includes(dispatch.state)
        )
          return null;
        const [[details]] = await connection.execute(
          `SELECT encrypted_payload FROM dmt_payout_dispatch_details
          WHERE payout_id=CAST(? AS UNSIGNED) AND user_id=CAST(? AS UNSIGNED)`,
          [payout.id, payout.user_id],
        );
        const [[quote]] = await connection.execute(
          `SELECT snapshot FROM payout_quotes WHERE id=? AND user_id=?`,
          [payout.quote_id, payout.user_id],
        );
        const snapshot = parseJson(quote?.snapshot);
        if (!details || !snapshot?.recipientId || !snapshot.transferMode)
          throw unavailable("DMT dispatch details are unavailable");
        const [[bank]] = await connection.execute(
          `SELECT b.*, CAST(b.recipient_id AS CHAR) AS recipientId
          FROM payout_beneficiaries b WHERE b.id=CAST(? AS UNSIGNED) AND b.user_id=CAST(? AS UNSIGNED) FOR SHARE`,
          [payout.beneficiary_id, payout.user_id],
        );
        if (
          !bank ||
          bank.recipientId !== snapshot.recipientId ||
          bank.gateway !== "PAYTEAM_LOCAL_BANK" ||
          bank.verification_status !== "VERIFIED"
        )
          throw unavailable("Verified DMT destination changed");
        const evidenceId = await currentRecipientEvidence(
          connection,
          payout.user_id,
          bank,
          { lock: true },
        );
        if (evidenceId !== snapshot.verificationEvidenceId)
          throw unavailable("DMT verification evidence changed");
        const [[accepted]] = await connection.execute(
          `SELECT account_holder_name FROM dmt_verification_acceptances
          WHERE evidence_id=CAST(? AS UNSIGNED)`,
          [evidenceId],
        );
        if (
          !accepted?.account_holder_name ||
          !bank.bank_catalogue_name ||
          !bank.bank_ifsc_code
        ) {
          throw unavailable("Verified DMT bank details are unavailable");
        }
        const contact = decryptDmtDispatchDetails(
          payout.id,
          details.encrypted_payload,
        );
        return {
          requestId: payout.request_id,
          amount: paiseToDecimal(BigInt(payout.amount_paise)),
          ...contact,
          accountNumber: decryptAccountNumber(bank.bank_account_ciphertext),
          ifscCode: bank.bank_ifsc_code,
          beneficiaryName: accepted.account_holder_name,
          bankName: bank.bank_catalogue_name,
          transferMode: snapshot.transferMode,
        };
      });
    },
    async listExpiredPayoutSubmissions() {
      const [rows] =
        await db.execute(`SELECT p.request_id FROM payout_dispatch_outbox d JOIN payouts p ON p.id = d.payout_id
        WHERE d.state = 'SUBMITTING' AND d.lease_until <= UTC_TIMESTAMP(3) ORDER BY d.lease_until, d.payout_id LIMIT 100`);
      return rows;
    },
    async listRecoverableDmtPayouts() {
      const [rows] = await db.execute(`SELECT p.request_id AS requestId,
        JSON_UNQUOTE(JSON_EXTRACT(q.snapshot,'$.transferMode')) AS mode, d.state
        FROM dmt_payout_dispatch_details x JOIN payouts p ON p.id=x.payout_id
        JOIN payout_quotes q ON q.id=p.quote_id JOIN payout_dispatch_outbox d ON d.payout_id=p.id
        WHERE (d.state='READY' OR (d.state='LEASED' AND d.lease_until<=UTC_TIMESTAMP(3))
          OR (d.state='SUBMITTING' AND d.lease_until<=UTC_TIMESTAMP(3)))
          AND p.status='PENDING' ORDER BY p.id LIMIT 50`);
      return rows;
    },
    async cancelUndispatchedPayout(requestId) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (payout.status === "CANCELLED") return payout;
        if (
          payout.status !== "PENDING" ||
          dispatch.submission_started_at ||
          !["READY", "LEASED"].includes(dispatch.state)
        ) {
          throw conflict(
            "Payout may have been submitted",
            "PAYOUT_DISPATCH_UNCERTAIN",
          );
        }
        return finalizePayout(
          connection,
          payout,
          dispatch,
          "CANCELLED",
          "UNDISPATCHED_CANCELLED",
        );
      });
    },
    // Internal accounting boundary for a validated immediate provider response.
    // An unsigned later callback must never call this method directly.
    async applyVerifiedPayoutOutcome(
      requestId,
      { status, evidenceReference, providerReference = null, utr = null },
    ) {
      if (
        !["SUCCESS", "FAILED"].includes(status) ||
        typeof evidenceReference !== "string" ||
        !/^[A-Za-z0-9._:-]{1,128}$/.test(evidenceReference) ||
        (providerReference !== null &&
          !/^[A-Za-z0-9_-]{1,128}$/.test(providerReference)) ||
        (utr !== null && !/^[A-Za-z0-9_-]{4,64}$/.test(utr))
      )
        throw invalid("A verified payout outcome reference is required");
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (
          payout.status === status &&
          dispatch.state === "CLOSED" &&
          dispatch.final_evidence_reference === evidenceReference
        )
          return payout;
        if (
          !["PENDING", "UNKNOWN"].includes(payout.status) ||
          !["SUBMITTING", "UNCERTAIN"].includes(dispatch.state)
        ) {
          throw conflict(
            "Payout outcome conflicts with stored state",
            "PAYOUT_OUTCOME_CONFLICT",
          );
        }
        if (providerReference || utr)
          await payoutWrite(
            connection,
            `UPDATE payouts SET
          provider_reference=COALESCE(?,provider_reference),provider_utr=COALESCE(?,provider_utr)
          WHERE id=CAST(? AS UNSIGNED)`,
            [providerReference, utr, payout.id],
          );
        return finalizePayout(
          connection,
          payout,
          dispatch,
          status,
          "VERIFIED_OUTCOME",
          evidenceReference,
        );
      });
    },
    async reconcileDmtPayout({
      adminId,
      requestId,
      amount,
      status,
      evidenceReference,
      utr,
    }) {
      payoutId(adminId);
      if (
        typeof requestId !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(requestId) ||
        typeof amount !== "string" ||
        !/^[1-9]\d{0,11}\.\d{2}$/.test(amount) ||
        !["SUCCESS", "FAILED"].includes(status) ||
        typeof evidenceReference !== "string" ||
        !/^[A-Za-z0-9._:/-]{8,128}$/.test(evidenceReference) ||
        (utr != null &&
          (typeof utr !== "string" || !/^[A-Za-z0-9_-]{4,64}$/.test(utr))) ||
        (status === "SUCCESS" && !utr)
      ) {
        throw invalid(
          "A confirmed dashboard outcome, transfer amount, reference and successful UTR are required",
        );
      }
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        const [[dmt]] = await connection.execute(
          `SELECT 1 FROM dmt_payout_dispatch_details
          WHERE payout_id=CAST(? AS UNSIGNED) AND user_id=CAST(? AS UNSIGNED)`,
          [payout.id, payout.user_id],
        );
        if (
          !dmt ||
          paiseToDecimal(
            storedPaise(payout.amount_paise, "transfer amount"),
          ) !== amount
        ) {
          throw conflict(
            "DMT payout reference or transfer amount does not match",
            "PAYOUT_OUTCOME_CONFLICT",
          );
        }
        const [[previous]] = await connection.execute(
          `SELECT status,evidence_reference AS evidenceReference,utr
          FROM dmt_payout_admin_reconciliations WHERE payout_id=CAST(? AS UNSIGNED)`,
          [payout.id],
        );
        if (
          payout.status === status &&
          dispatch.state === "CLOSED" &&
          previous?.status === status &&
          previous.evidenceReference === evidenceReference &&
          (previous.utr || null) === (utr || null)
        )
          return payout;
        if (
          !["PENDING", "UNKNOWN"].includes(payout.status) ||
          !["SUBMITTING", "UNCERTAIN"].includes(dispatch.state)
        ) {
          throw conflict(
            "Payout outcome conflicts with stored state",
            "PAYOUT_OUTCOME_CONFLICT",
          );
        }
        await payoutWrite(
          connection,
          `INSERT INTO dmt_payout_admin_reconciliations
          (payout_id,admin_user_id,status,evidence_reference,utr) VALUES (?,?,?,?,?)`,
          [payout.id, adminId, status, evidenceReference, utr || null],
        );
        if (utr)
          await payoutWrite(
            connection,
            `UPDATE payouts SET provider_utr=? WHERE id=CAST(? AS UNSIGNED)`,
            [utr, payout.id],
          );
        return finalizePayout(
          connection,
          payout,
          dispatch,
          status,
          "ADMIN_RECONCILIATION",
          evidenceReference,
        );
      });
    },
  });
}
