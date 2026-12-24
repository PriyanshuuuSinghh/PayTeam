import { createHash } from "node:crypto";
import {
  conflict,
  invalid,
  notConfigured,
  unavailable,
} from "../../payment.errors.js";

const lower = (a, b) => (a < b ? a : b);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const isReference = (value) =>
  typeof value === "string" && /^[A-Za-z0-9._:/-]{1,128}$/.test(value);
const isId = (value) =>
  typeof value === "string" &&
  /^[1-9]\d{0,19}$/.test(value) &&
  BigInt(value) <= 18446744073709551615n;

// The caller holds the MAIN wallet lock. Use current reads under REPEATABLE READ.
async function readPayoutEligibility(connection, userId, mainPaise) {
  const [ledger] = await connection.execute(
    `SELECT CAST(l.id AS CHAR) AS id, entry_type, reason,
    CAST(payment_id AS CHAR) AS payment_id,
    CAST(bbps_order_id AS CHAR) AS bbps_order_id, CAST(related_entry_id AS CHAR) AS related_entry_id,
    CAST(CAST(balance_before * 100 AS SIGNED) AS CHAR) AS before_paise,
    CAST(CAST(balance_after * 100 AS SIGNED) AS CHAR) AS after_paise
    FROM wallet_ledger_entries l FORCE INDEX (uq_wallet_ledger_owner_entry)
    WHERE l.user_id = CAST(? AS UNSIGNED) AND l.wallet_balance_type = 'MAIN' ORDER BY l.id FOR SHARE`,
    [userId],
  );
  const [events] = await connection.execute(
    `SELECT kind, CAST(ledger_entry_id AS CHAR) AS ledger_entry_id,
    CAST(delta_paise AS CHAR) AS delta_paise, evidence_hash, CAST(proven_paise AS CHAR) AS proven_paise, policy_version
    FROM payout_eligibility_events WHERE user_id = CAST(? AS UNSIGNED) ORDER BY id FOR SHARE`,
    [userId],
  );

  let available = 0n;
  let complete = true;
  const heldByDebit = new Map();
  const trackedMovements = new Map();
  const cutover = BigInt(
    events.find((event) => event.kind === "BASELINE")?.ledger_entry_id ?? "0",
  );
  for (const event of events) {
    const delta = BigInt(event.delta_paise);
    available += delta;
    if (available < 0n) complete = false;
    if (event.kind === "PAYOUT_HOLD")
      heldByDebit.set(event.ledger_entry_id, -delta);
    if (["PAYOUT_HOLD", "MAIN_DEBIT", "PAYOUT_RELEASE", "BBPS_REFUND"].includes(event.kind)) {
      trackedMovements.set(event.ledger_entry_id, { kind: event.kind, delta });
    }
  }

  const ledgerById = new Map(ledger.map(entry => [entry.id, entry]));
  let balance = 0n;
  for (const entry of ledger) {
    const before = BigInt(entry.before_paise);
    const after = BigInt(entry.after_paise);
    if (balance !== before || after < 0n) complete = false;
    if (BigInt(entry.id) > cutover) {
      const movement = trackedMovements.get(entry.id);
      if (after < before && entry.reason === "PAYOUT_DEBIT") {
        if (
          movement?.kind !== "PAYOUT_HOLD" ||
          movement.delta !== after - before
        )
          complete = false;
      } else if (after < before) {
        if (movement?.kind !== "MAIN_DEBIT" || movement.delta < after - before)
          complete = false;
      } else if (entry.reason === "BBPS_REFUND") {
        const debit = ledgerById.get(entry.related_entry_id);
        const original = trackedMovements.get(entry.related_entry_id);
        if (entry.entry_type !== "CREDIT" || !entry.bbps_order_id ||
          debit?.bbps_order_id !== entry.bbps_order_id || debit?.reason !== "BBPS_RESERVATION" ||
          BigInt(debit.id) >= BigInt(entry.id) ||
          BigInt(debit.before_paise) - BigInt(debit.after_paise) !== after - before ||
          original?.kind !== "MAIN_DEBIT" || movement?.kind !== "BBPS_REFUND" ||
          movement.delta !== -original.delta || movement.delta > after - before)
          complete = false;
      } else if (entry.reason === "PAYOUT_RELEASE") {
        if (
          movement?.kind !== "PAYOUT_RELEASE" ||
          movement.delta > after - before
        )
          complete = false;
      }
    }
    balance = after;
  }
  const disputed = events.some((event) => event.kind === "REVOKE");
  return {
    available,
    complete: complete && balance === mainPaise && available <= mainPaise,
    disputed,
    ledger,
    events,
    heldByDebit,
  };
}

function requirePayoutEligibility(state) {
  if (state.disputed)
    throw conflict(
      "Payout eligibility is frozen for disputed evidence",
      "PAYOUT_ELIGIBILITY_DISPUTED",
    );
  if (!state.complete)
    throw conflict(
      "MAIN ledger or eligibility history is incomplete",
      "PAYOUT_ELIGIBILITY_INCOMPLETE",
    );
}

async function recordPayoutEligibility(
  connection,
  {
    userId,
    kind,
    entryId,
    delta,
    evidenceHash = null,
    provenPaise = null,
    policy = null,
  },
) {
  const [result] = await connection.execute(
    `INSERT INTO payout_eligibility_events
    (user_id, kind, ledger_entry_id, delta_paise, event_key, evidence_hash, proven_paise, policy_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      kind,
      entryId,
      delta.toString(),
      `${kind.toLowerCase()}:${entryId}`,
      evidenceHash,
      provenPaise,
      policy,
    ],
  );
  if (result.affectedRows !== 1)
    throw unavailable("Payout eligibility event was not recorded");
}

// Internal boundary only. No clearing verifier is configured by the application.
async function verifyEligibilityProof(verifier, input, { allowPending = false } = {}) {
  if (typeof verifier !== "function")
    throw notConfigured("Payout clearing evidence");
  if (
    !isId(input.userId) ||
    !isId(input.ledgerEntryId) ||
    !isReference(input.proofReference)
  )
    throw invalid("A MAIN credit and proof reference are required");
  const proof = await verifier(Object.freeze({ ...input }));
  if (allowPending && proof === null) return null;
  if (
    !proof ||
    proof.userId !== input.userId ||
    proof.ledgerEntryId !== input.ledgerEntryId ||
    !isReference(proof.evidenceKey) ||
    !isReference(proof.policyVersion) ||
    proof.policyVersion.length > 64 ||
    typeof proof.amountPaise !== "string" ||
    !/^[1-9]\d{0,17}$/.test(proof.amountPaise)
  )
    throw invalid("Verified clearing evidence does not match the MAIN credit");
  return { ...proof, evidenceHash: hash(`clearing:${proof.evidenceKey}`) };
}

async function grantPayoutEligibility(
  connection,
  state,
  { userId, ledgerEntryId },
  proof,
) {
  requirePayoutEligibility(state);
  const index = state.ledger.findIndex((entry) => entry.id === ledgerEntryId);
  const credit = state.ledger[index];
  if (
    credit?.entry_type !== "CREDIT" ||
    credit.reason !== "ADD_MONEY_SETTLEMENT" ||
    !credit.payment_id
  ) {
    throw invalid("Only posted MAIN principal can receive payout eligibility");
  }
  const prior = state.events.find(
    (event) =>
      event.kind === "GRANT" && event.ledger_entry_id === ledgerEntryId,
  );
  if (prior) {
    if (
      prior.evidence_hash === proof.evidenceHash &&
      prior.proven_paise === proof.amountPaise &&
      prior.policy_version === proof.policyVersion
    ) {
      return { grantedPaise: prior.delta_paise, replayed: true };
    }
    throw conflict(
      "Clearing evidence already recorded for this credit",
      "PAYOUT_PROOF_REUSED",
    );
  }

  let laterDebits = 0n;
  for (const entry of state.ledger.slice(index + 1)) {
    const debit = BigInt(entry.before_paise) - BigInt(entry.after_paise);
    if (debit > 0n) laterDebits += debit;
  }
  const proven =
    lower(
      BigInt(credit.after_paise) - BigInt(credit.before_paise),
      BigInt(proof.amountPaise),
    ) - laterDebits;
  const balance = BigInt(state.ledger.at(-1).after_paise);
  const delta = proven > 0n ? lower(proven, balance - state.available) : 0n;
  try {
    await recordPayoutEligibility(connection, {
      userId,
      kind: "GRANT",
      entryId: ledgerEntryId,
      delta,
      evidenceHash: proof.evidenceHash,
      provenPaise: proof.amountPaise,
      policy: proof.policyVersion,
    });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY")
      throw conflict(
        "Clearing evidence has already been used",
        "PAYOUT_PROOF_REUSED",
      );
    throw error;
  }
  return { grantedPaise: delta.toString(), replayed: false };
}

async function revokePayoutEligibility(
  connection,
  state,
  { userId, ledgerEntryId, disputeReference },
) {
  if (!isId(userId) || !isId(ledgerEntryId) || !isReference(disputeReference))
    throw invalid("A MAIN credit and dispute reference are required");
  if (
    !state.ledger.some(
      (entry) =>
        entry.id === ledgerEntryId &&
        entry.entry_type === "CREDIT" &&
        entry.payment_id,
    )
  ) {
    throw invalid("Dispute does not match a posted MAIN credit");
  }
  const evidenceHash = hash(`dispute:${ledgerEntryId}:${disputeReference}`);
  const prior = state.events.find(
    (event) =>
      event.kind === "REVOKE" && event.ledger_entry_id === ledgerEntryId,
  );
  if (prior?.evidence_hash === evidenceHash)
    return { frozen: true, replayed: true };
  if (prior)
    throw conflict(
      "A dispute was already recorded for this credit",
      "PAYOUT_ELIGIBILITY_DISPUTED",
    );
  // Proven funds are pooled. A dispute parks all eligibility until reviewed;
  // the customer's actual wallet balance is unaffected.
  const delta = state.available > 0n ? -state.available : 0n;
  await recordPayoutEligibility(connection, {
    userId,
    kind: "REVOKE",
    entryId: ledgerEntryId,
    delta,
    evidenceHash,
  });
  return { frozen: true, replayed: false };
}

export {
  readPayoutEligibility,
  requirePayoutEligibility,
  recordPayoutEligibility,
  verifyEligibilityProof,
  grantPayoutEligibility,
  revokePayoutEligibility,
};
