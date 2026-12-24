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
  paiseToDecimal,
} from "../../shared/paymentPersistence.js";

export function createReconciliationRepository({ db, transaction }) {
  return {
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
