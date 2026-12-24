import { randomUUID } from "node:crypto";
import ApiError from "../../../../utils/ApiError.js";
import { unavailable, conflict, invalid } from "../../payment.errors.js";
import {
  readPayoutEligibility,
  requirePayoutEligibility,
} from "../financial/payoutEligibility.js";
import { currentRecipientEvidence } from "../recipients/recipientAccess.js";
import { decryptAccountNumber } from "../../../kyc/bank-details/bankAccountEncryption.js";
import { requireFinancialKyc } from "../../../kyc/financialEligibility.js";
import { decryptDmtDispatchDetails } from "./dmtDispatchDetails.js";
import {
  withPayoutSubmissionLock,
  payoutWrite,
  lockMainWallet,
  payoutEvent,
  requireProductionDispatch,
  lockPayoutDispatch,
  savePayoutStatus,
  finalizePayout,
} from "../financial/payoutPersistence.js";
import { paiseToDecimal, parseJson } from "../../shared/paymentPersistence.js";

export function createDispatchRepository({
  db,
  transaction,
  payoutPolicy,
  scopedRepository,
}) {
  return {
    async withDmtSubmissionLock(requestId, work) {
      return withPayoutSubmissionLock(
        db,
        requestId,
        async (connection) => {
          // Reuse the lock-owning connection for each short transaction. Never
          // hold a DB transaction open across the provider HTTP request.
          const scopedConnection = new Proxy(connection, {
            get(target, property) {
              if (property === "release") return () => {};
              const value = Reflect.get(target, property);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
          const scoped = scopedRepository({
            execute: (...args) => connection.execute(...args),
            getConnection: async () => scopedConnection,
          });
          return work(scoped);
        },
        0,
      );
    },
    async claimPayoutDispatch(requestId) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        await requireFinancialKyc(connection, payout.user_id);
        if (
          payout.status !== "PENDING" ||
          dispatch.submission_started_at ||
          !(
            dispatch.state === "READY" ||
            (dispatch.state === "LEASED" && dispatch.expired)
          )
        )
          return null;
        await requireProductionDispatch(
          connection,
          payout,
          dispatch,
          payoutPolicy,
        );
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
        await requireFinancialKyc(connection, payout.user_id);
        if (
          payout.status !== "PENDING" ||
          dispatch.state !== "LEASED" ||
          dispatch.expired ||
          !leaseToken ||
          dispatch.lease_token !== leaseToken
        )
          return null;
        await requireProductionDispatch(
          connection,
          payout,
          dispatch,
          payoutPolicy,
        );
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
        if (Number(dispatch.isDmt)) {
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
            bank.status !== "ACTIVE" ||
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
          `UPDATE payout_dispatch_outbox SET state = 'SUBMITTING', submission_started_at = UTC_TIMESTAMP(3),
          lease_until = UTC_TIMESTAMP(3) + INTERVAL 60 SECOND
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
      const mark = async (connection) => {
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
        if (leaseToken === null)
          await requireProductionDispatch(connection, payout, dispatch);
        await payoutWrite(
          connection,
          `UPDATE payout_dispatch_outbox SET state = 'UNCERTAIN',
          next_status_check_at = IF(?, COALESCE(next_status_check_at, UTC_TIMESTAMP(3) + INTERVAL 15 SECOND), NULL), lease_token = NULL, lease_until = NULL
          WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'SUBMITTING'`,
          [Number(dispatch.isDmt), payout.id],
        );
        return savePayoutStatus(
          connection,
          payout,
          "UNKNOWN",
          "SUBMISSION_UNCERTAIN",
        );
      };
      return leaseToken === null
        ? withPayoutSubmissionLock(
            db,
            requestId,
            (connection) => transaction(mark, connection),
            0,
          )
        : transaction(mark);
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
          `UPDATE payout_dispatch_outbox SET state='UNCERTAIN',
          next_status_check_at=COALESCE(next_status_check_at, UTC_TIMESTAMP(3) + INTERVAL 15 SECOND), lease_token=NULL, lease_until=NULL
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
          WHERE evidence_id=CAST(? AS UNSIGNED) AND declined_at IS NULL FOR SHARE`,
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
    async listRecoverableDmtPayouts(afterId = "0") {
      const [rows] = await db.execute(
        `SELECT CAST(p.id AS CHAR) AS id, p.request_id AS requestId,
        JSON_UNQUOTE(JSON_EXTRACT(q.snapshot,'$.transferMode')) AS mode, d.state
        FROM dmt_payout_dispatch_details x JOIN payouts p ON p.id=x.payout_id
        JOIN payout_quotes q ON q.id=p.quote_id JOIN payout_dispatch_outbox d ON d.payout_id=p.id
        WHERE (d.state='READY' OR (d.state='LEASED' AND d.lease_until<=UTC_TIMESTAMP(3))
          OR (d.state='SUBMITTING' AND d.lease_until<=UTC_TIMESTAMP(3)))
          AND p.status='PENDING' AND p.id > CAST(? AS UNSIGNED)
          ORDER BY p.id LIMIT 50`,
        [afterId],
      );
      return rows;
    },
    async cancelUndispatchedPayout(requestId, leaseToken = null) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (payout.status === "CANCELLED") return payout;
        if (
          leaseToken &&
          (dispatch.state !== "LEASED" || dispatch.lease_token !== leaseToken)
        )
          return null;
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
        await requireProductionDispatch(
          connection,
          payout,
          dispatch,
          payoutPolicy,
        );
        return finalizePayout(
          connection,
          payout,
          dispatch,
          "CANCELLED",
          "UNDISPATCHED_CANCELLED",
        );
      });
    },
  };
}
