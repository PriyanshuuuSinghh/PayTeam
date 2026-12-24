import ApiError from "../../../../utils/ApiError.js";
import { conflict, invalid } from "../../payment.errors.js";
import { payoutId } from "../transfer/payoutTerms.js";
import {
  withPayoutSubmissionLock,
  payoutWrite,
  requireProductionDispatch,
  lockPayoutDispatch,
  finalizePayout,
} from "../financial/payoutPersistence.js";
import {
  storedPaise,
  decimalToPaise,
  paiseToDecimal,
} from "../../shared/paymentPersistence.js";

export function createReconciliationRepository({ db, transaction }) {
  return {
    async scheduleDmtStatusCheck(requestId, amount) {
      await db.execute(
        `UPDATE payouts p JOIN payout_dispatch_outbox d ON d.payout_id=p.id
         JOIN dmt_payout_dispatch_details x ON x.payout_id=p.id AND x.user_id=p.user_id
         JOIN payout_reservations r ON r.payout_id=p.id AND r.state='HELD'
         JOIN dmt_payout_request_claims c ON c.quote_id=p.quote_id AND c.user_id=p.user_id
           AND c.idempotency_key=p.idempotency_key AND c.funding_mode='WALLET'
         SET d.next_status_check_at=UTC_TIMESTAMP(3)+INTERVAL 15 SECOND
         WHERE p.request_id=? AND p.amount_paise=CAST(? AS UNSIGNED)
           AND p.status IN ('PENDING','UNKNOWN') AND d.state IN ('SUBMITTING','UNCERTAIN')
           AND d.submission_started_at IS NOT NULL AND d.status_check_attempts=0
           AND d.next_status_check_at IS NULL`,
        [requestId, decimalToPaise(amount).toString()],
      );
    },

    async listDueDmtChecks(cursor) {
      const [rows] = await db.execute(
        `SELECT CAST(d.payout_id AS CHAR) AS id, p.request_id AS requestId,
                CAST(d.next_status_check_at AS CHAR) AS due
         FROM payout_dispatch_outbox d JOIN payouts p ON p.id=d.payout_id
         WHERE d.state='UNCERTAIN' AND d.next_status_check_at<=UTC_TIMESTAMP(3)
           AND (d.next_status_check_at>? OR (d.next_status_check_at=? AND d.payout_id>CAST(? AS UNSIGNED)))
         ORDER BY d.next_status_check_at,d.payout_id LIMIT 50`,
        [cursor.due, cursor.due, cursor.id],
      );
      return rows;
    },

    async claimDmtStatusCheck(requestId) {
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (
          !Number(dispatch.isDmt) ||
          dispatch.state !== "UNCERTAIN" ||
          !["PENDING", "UNKNOWN"].includes(payout.status) ||
          payout.provider_utr ||
          !dispatch.next_status_check_at ||
          dispatch.status_check_attempts >= 2
        )
          return null;
        await requireProductionDispatch(connection, payout, dispatch);
        // Consume the slot before HTTP. A crash can lose a check but never replay it.
        const [result] = await connection.execute(
          `UPDATE payout_dispatch_outbox SET
             next_status_check_at=IF(status_check_attempts=0,UTC_TIMESTAMP(3)+INTERVAL 5 MINUTE,NULL),
             status_check_attempts=status_check_attempts+1
           WHERE payout_id=CAST(? AS UNSIGNED) AND next_status_check_at<=UTC_TIMESTAMP(3)
             AND status_check_attempts<2 AND state='UNCERTAIN'`,
          [payout.id],
        );
        if (!result.affectedRows) return null;
        // The last slot may be interrupted. Leave a durable review flag until
        // a terminal settlement clears it, even if the worker crashes.
        if (
          Number(dispatch.status_check_attempts) === 1 &&
          payout.status === "PENDING"
        )
          await connection.execute(
            "UPDATE payouts SET reconciliation_required=1 WHERE id=CAST(? AS UNSIGNED)",
            [payout.id],
          );
        return {
          requestId,
          amount: paiseToDecimal(
            storedPaise(payout.amount_paise, "transfer amount"),
          ),
          providerReference: payout.provider_reference,
        };
      });
    },
    // Internal accounting boundary for validated initiation and status responses.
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
          (typeof providerReference !== "string" ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(providerReference))) ||
        (utr !== null &&
          (typeof utr !== "string" || !/^[A-Za-z0-9_-]{4,64}$/.test(utr)))
      )
        throw invalid("A verified payout outcome reference is required");
      return transaction(async (connection) => {
        const { payout, dispatch } = await lockPayoutDispatch(
          connection,
          requestId,
        );
        if (
          (payout.provider_reference &&
            providerReference &&
            payout.provider_reference !== providerReference) ||
          (payout.provider_utr && utr && payout.provider_utr !== utr)
        )
          throw conflict(
            "Payout provider evidence conflicts with stored state",
            "PAYOUT_OUTCOME_CONFLICT",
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
        if (Number(dispatch.isDmt)) {
          if (
            !providerReference ||
            (status === "SUCCESS" && !utr) ||
            (status === "FAILED" && utr)
          )
            throw invalid("Incomplete DMT outcome evidence");
          await requireProductionDispatch(connection, payout, dispatch);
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
        (status === "SUCCESS" ? !utr : utr != null)
      ) {
        throw invalid(
          "A confirmed dashboard outcome, transfer amount, reference and successful UTR are required",
        );
      }
      return withPayoutSubmissionLock(
        db,
        requestId,
        (connection) =>
          transaction(async (connection) => {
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
              dispatch.state !== "UNCERTAIN"
            ) {
              throw conflict(
                "Payout outcome conflicts with stored state",
                "PAYOUT_OUTCOME_CONFLICT",
              );
            }
            await requireProductionDispatch(connection, payout, dispatch);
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
          }, connection),
        1,
      );
    },
  };
}
