import ApiError from "../../../utils/ApiError.js";
import { unavailable, conflict, invalid } from "../payment.errors.js";
import { MAX_WALLET_PAISE, decimalToPaise, digest, paiseToDecimal, storedPaise } from "../paymentPersistenceValues.js";
import { readPayoutEligibility, recordPayoutEligibility } from "./payoutEligibility.js";
import { PAYOUT_SELECT } from "./payoutReceipt.repository.js";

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

async function lockPayoutDispatch(connection, requestId) {
  const [[payout]] = await connection.execute(
    `${PAYOUT_SELECT} WHERE request_id = ? FOR UPDATE`,
    [requestId],
  );
  if (!payout) throw new ApiError(404, "Payout not found", [], "NOT_FOUND");
  const [[dispatch]] = await connection.execute(
    `SELECT *, lease_until <= UTC_TIMESTAMP(3) AS expired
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
    `UPDATE payout_dispatch_outbox SET state = 'CLOSED', lease_token = NULL, lease_until = NULL,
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

export { payoutWrite, lockMainWallet, writePayoutWallet, payoutEvent, lockPayoutDispatch, savePayoutStatus, finalizePayout };
