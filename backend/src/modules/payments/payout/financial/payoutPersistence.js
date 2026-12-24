import ApiError from "../../../../utils/ApiError.js";
import { getRuntimeEnvironment } from "../../../../config/env.js";
import { unavailable, conflict } from "../../payment.errors.js";
import { hashIdempotencyPayload } from "../../paymentIdempotency.js";
import { fingerprintPayoutRecovery } from "../../../kyc/bank-details/bankAccountEncryption.js";
import {
  readPayoutEligibility,
  recordPayoutEligibility,
} from "./payoutEligibility.js";
import {
  storedPaise,
  decimalToPaise,
  paiseToDecimal,
  parseJson,
  digest,
} from "../../shared/paymentPersistence.js";

const PAYOUT_SELECT = `SELECT CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS user_id, CAST(beneficiary_id AS CHAR) AS beneficiary_id, request_id, idempotency_payload_hash,
  CAST(amount_paise AS CHAR) AS amount_paise, CAST(total_debit_paise AS CHAR) AS total_debit_paise,
  quote_id, currency, status, reconciliation_required, provider_reference, provider_utr
  FROM payouts`;
const MAX_WALLET_PAISE = 999999999999999999n;

async function withPayoutSubmissionLock(db, requestId, work, waitSeconds) {
  const name = digest(`payteam:dmt-submission:v1:${requestId}`);
  const connection = await db.getConnection();
  let acquired = false;
  let discard = false;
  try {
    let row;
    try {
      [[row]] = await connection.execute("SELECT GET_LOCK(?, ?) AS acquired", [
        name,
        waitSeconds,
      ]);
    } catch (error) {
      discard = true;
      throw error;
    }
    acquired = Number(row?.acquired) === 1;
    if (!acquired)
      throw conflict(
        "Payout submission or reconciliation is in progress",
        "PAYOUT_SUBMISSION_IN_PROGRESS",
      );
    return await work(connection);
  } finally {
    if (acquired) {
      try {
        const [[row]] = await connection.execute(
          "SELECT RELEASE_LOCK(?) AS released",
          [name],
        );
        if (Number(row?.released) !== 1) discard = true;
      } catch {
        discard = true;
      }
    }
    if (discard) connection.destroy();
    else connection.release();
  }
}

async function payoutWrite(connection, sql, values) {
  const [result] = await connection.execute(sql, values);
  if (result.affectedRows !== 1)
    throw unavailable("Payout write did not affect exactly one row");
}

async function lockMainWallet(connection, userId) {
  const [[wallet]] = await connection.execute(
    "SELECT CAST(mainbalance AS CHAR) AS mainbalance FROM user_wallets WHERE user_id = CAST(? AS UNSIGNED) FOR UPDATE",
    [userId],
  );
  if (!wallet) throw unavailable("Customer wallet is not initialized");
  const balance = decimalToPaise(wallet.mainbalance);
  if (balance < 0n) throw unavailable("Customer wallet balance is invalid");
  return balance;
}

async function writePayoutWallet(
  connection,
  payout,
  before,
  after,
  amount,
  originalDebit = null,
) {
  await payoutWrite(
    connection,
    "UPDATE user_wallets SET mainbalance = ? WHERE user_id = CAST(? AS UNSIGNED) AND mainbalance = CAST(? AS DECIMAL(18,2))",
    [paiseToDecimal(after), payout.user_id, paiseToDecimal(before)],
  );
  const reason = originalDebit ? "PAYOUT_RELEASE" : "PAYOUT_DEBIT";
  await payoutWrite(
    connection,
    `INSERT INTO wallet_ledger_entries (user_id, wallet_balance_type, entry_type, amount,
    balance_before, balance_after, payout_id, related_entry_id, idempotency_key, reason)
    VALUES (?, 'MAIN', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      payout.user_id,
      originalDebit ? "CREDIT" : "DEBIT",
      paiseToDecimal(amount),
      paiseToDecimal(before),
      paiseToDecimal(after),
      payout.id,
      originalDebit,
      digest(
        `${payout.request_id}:${originalDebit ? "payout-release" : "payout-debit"}`,
      ),
      reason,
    ],
  );
  const [[entry]] = await connection.execute(
    "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
  );
  return entry.id;
}

async function payoutEvent(
  connection,
  payoutId,
  previous,
  next,
  reason,
  evidenceReference = null,
) {
  await payoutWrite(
    connection,
    `INSERT INTO payout_state_events (payout_id, previous_status, new_status, reason, evidence_reference)
    VALUES (?, ?, ?, ?, ?)`,
    [payoutId, previous, next, reason, evidenceReference],
  );
}

// Bind the immutable
// quote, encrypted contact and exact wallet debit to the original payout.
function fundedSubmissionKey(payout, snapshot, debitId, payload) {
  return fingerprintPayoutRecovery(
    hashIdempotencyPayload([
      payout.id,
      payout.request_id,
      payout.user_id,
      payout.beneficiary_id,
      payout.quote_id,
      payout.idempotency_payload_hash,
      payout.currency,
      payout.amount_paise,
      payout.total_debit_paise,
      snapshot,
      debitId,
      payload.toString("base64"),
    ]),
  );
}

// Called under the payout and outbox locks. Never upgrade a legacy key on read.
async function requireProductionDispatch(connection, payout, dispatch, policy) {
  if (
    !Number(dispatch.isDmt) &&
    !policy?.mode &&
    getRuntimeEnvironment() !== "production"
  )
    return;
  const [[row]] = await connection.execute(
    `SELECT q.snapshot, x.encrypted_payload, CAST(r.debit_entry_id AS CHAR) AS debitId,
       EXISTS (SELECT 1 FROM payout_state_events e WHERE e.payout_id=p.id
               AND e.reason='SUBMISSION_MAY_HAVE_STARTED') AS submitted
     FROM payouts p
     JOIN payout_quotes q ON q.id=p.quote_id AND q.user_id=p.user_id AND q.beneficiary_id=p.beneficiary_id
     JOIN dmt_payout_request_claims c ON c.user_id=p.user_id AND c.idempotency_key=p.idempotency_key
       AND c.quote_id=p.quote_id AND c.funding_mode='WALLET'
     JOIN dmt_payout_dispatch_details x ON x.payout_id=p.id AND x.user_id=p.user_id
     JOIN payout_reservations r ON r.payout_id=p.id AND r.user_id=p.user_id
       AND r.state='HELD' AND r.amount_paise=p.total_debit_paise
     WHERE p.id=CAST(? AS UNSIGNED) FOR SHARE`,
    [payout.id],
  );
  const snapshot = parseJson(row?.snapshot);
  const started = ["SUBMITTING", "UNCERTAIN"].includes(dispatch.state);
  if (
    snapshot?.fundingMode !== "WALLET" ||
    snapshot.serviceId !== "DMT" ||
    Number(row.submitted) !== Number(started) ||
    Boolean(dispatch.submission_started_at) !== started ||
    (!started &&
      (payout.provider_reference ||
        payout.provider_utr ||
        Number(payout.reconciliation_required) !== 0 ||
        snapshot.transferMode !== policy?.mode ||
        snapshot.policyRevision !== policy?.revision)) ||
    dispatch.submission_key !==
      fundedSubmissionKey(payout, snapshot, row.debitId, row.encrypted_payload)
  )
    throw conflict(
      "Payout requires individual review",
      "PAYOUT_RECOVERY_REVIEW",
    );
}

async function lockPayoutDispatch(connection, requestId) {
  const [[payout]] = await connection.execute(
    `${PAYOUT_SELECT} WHERE request_id = ? FOR UPDATE`,
    [requestId],
  );
  if (!payout || payout.request_id !== requestId)
    throw new ApiError(404, "Payout not found", [], "NOT_FOUND");
  const [[dispatch]] = await connection.execute(
    `SELECT *, lease_until <= UTC_TIMESTAMP(3) AS expired,
      EXISTS (SELECT 1 FROM dmt_payout_dispatch_details d WHERE d.payout_id=payout_dispatch_outbox.payout_id) AS isDmt
    FROM payout_dispatch_outbox WHERE payout_id = CAST(? AS UNSIGNED) FOR UPDATE`,
    [payout.id],
  );
  if (!dispatch)
    throw conflict(
      "Payout has no durable dispatch history",
      "PAYOUT_DISPATCH_HISTORY_MISSING",
    );
  return {
    payout,
    dispatch: { ...dispatch, expired: Number(dispatch.expired) === 1 },
  };
}

async function savePayoutStatus(
  connection,
  payout,
  status,
  reason,
  evidenceReference = null,
) {
  const reconciliationRequired = Number(status === "UNKNOWN");
  await payoutWrite(
    connection,
    `UPDATE payouts SET status = ?, reconciliation_required = ? WHERE id = CAST(? AS UNSIGNED) AND status = ?`,
    [status, reconciliationRequired, payout.id, payout.status],
  );
  await payoutEvent(
    connection,
    payout.id,
    payout.status,
    status,
    reason,
    evidenceReference,
  );
  return { ...payout, status, reconciliation_required: reconciliationRequired };
}

async function finalizePayout(
  connection,
  payout,
  dispatch,
  status,
  reason,
  evidenceReference = null,
) {
  // Existing payout/outbox first, then wallet, reservation and ledger. Creation
  // locks the wallet first and only inserts new payout rows. It never locks a replay row.
  const before = await lockMainWallet(connection, payout.user_id);
  const [[reservation]] = await connection.execute(
    `SELECT CAST(amount_paise AS CHAR) AS amount_paise,
    CAST(debit_entry_id AS CHAR) AS debit_entry_id FROM payout_reservations WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'HELD' FOR UPDATE`,
    [payout.id],
  );
  if (
    !reservation ||
    reservation.amount_paise !==
      (payout.total_debit_paise ?? payout.amount_paise)
  )
    throw unavailable("Payout reservation could not be confirmed");
  if (status !== "SUCCESS") {
    const amount = storedPaise(reservation.amount_paise, "reservation amount");
    if (before + amount > MAX_WALLET_PAISE)
      throw unavailable("Payout release exceeds the wallet storage range");
    const eligibility = await readPayoutEligibility(
      connection,
      payout.user_id,
      before,
    );
    const restore =
      eligibility.complete &&
      !eligibility.disputed &&
      eligibility.heldByDebit.get(reservation.debit_entry_id) === amount;
    const releaseId = await writePayoutWallet(
      connection,
      payout,
      before,
      before + amount,
      amount,
      reservation.debit_entry_id,
    );
    await recordPayoutEligibility(connection, {
      userId: payout.user_id,
      kind: "PAYOUT_RELEASE",
      entryId: releaseId,
      delta: restore ? amount : 0n,
    });
  }
  await payoutWrite(
    connection,
    "UPDATE payout_reservations SET state = ? WHERE payout_id = CAST(? AS UNSIGNED) AND state = 'HELD'",
    [status === "SUCCESS" ? "CONSUMED" : "RELEASED", payout.id],
  );
  await payoutWrite(
    connection,
    `UPDATE payout_dispatch_outbox SET state = 'CLOSED', next_status_check_at = NULL, lease_token = NULL, lease_until = NULL,
    final_evidence_reference = ? WHERE payout_id = CAST(? AS UNSIGNED) AND state = ?`,
    [evidenceReference, payout.id, dispatch.state],
  );
  const finalized = await savePayoutStatus(
    connection,
    payout,
    status,
    reason,
    evidenceReference,
  );
  return finalized;
}

export {
  PAYOUT_SELECT,
  MAX_WALLET_PAISE,
  withPayoutSubmissionLock,
  payoutWrite,
  lockMainWallet,
  writePayoutWallet,
  payoutEvent,
  fundedSubmissionKey,
  requireProductionDispatch,
  lockPayoutDispatch,
  savePayoutStatus,
  finalizePayout,
};
