import { createHash, randomUUID } from "node:crypto";
import pool from "../../../config/db.js";
import { getRuntimeEnvironment } from "../../../config/env.js";
import { conflict, invalid, unavailable } from "../payment.errors.js";
import {
  assertIdempotencyPayloadMatches,
  hashIdempotencyPayload,
  validateIdempotencyKey,
} from "../paymentIdempotency.js";
import { decryptAccountNumber } from "../../kyc/bank-details/bankAccountEncryption.js";
import { currentRecipientEvidence } from "./recipientAccess.js";
import {
  decryptDmtDispatchDetails,
  encryptDmtDispatchDetails,
  validateDmtDispatchDetails,
} from "./dmtDispatchDetails.js";
import {
  currentPayoutTerms,
  payoutId,
  payoutQuoteFingerprint,
  quoteCredentials,
} from "./payoutTerms.js";

const select = `SELECT CAST(id AS CHAR) AS id, CAST(user_id AS CHAR) AS userId,
  CAST(beneficiary_id AS CHAR) AS beneficiaryId, request_id AS requestId,
  CAST(amount_paise AS CHAR) AS principalPaise, CAST(fee_paise AS CHAR) AS feePaise,
  status, dispatch_state AS dispatchState, reconciliation_required AS reconciliationRequired,
  provider_reference AS providerReference, utr, idempotency_payload_hash AS payloadHash,
  quote_id AS quoteId, quote_fingerprint AS quoteFingerprint, command_ciphertext AS commandCiphertext,
  evidence_reference AS evidenceReference
  FROM dmt_dev_unfunded_payouts`;

// Development-only mode: this skips the PayTeam wallet, not the provider payout.
export function developmentPayoutSettings(env = process.env) {
  if (env.DMT_DEV_UNFUNDED_PAYOUT_ENABLED !== "true") return null;
  if (
    getRuntimeEnvironment(env) !== "development" ||
    env.APP_ENV !== "development" ||
    env.NIXASOFT_DMT_PAYOUT_ENABLED !== "true"
  ) {
    throw new Error(
      "Unfunded DMT provider payouts require explicit development configuration",
    );
  }
  // This is a development-only PayTeam wallet bypass, not a provider-sandbox
  // selector. Pricing, amount validation and provider acceptance still apply.
  return Object.freeze({ enabled: true });
}

const format = (value) =>
  `${BigInt(value) / 100n}.${String(BigInt(value) % 100n).padStart(2, "0")}`;
function publicRecord(row) {
  return {
    payoutId: row.id,
    request_id: row.requestId,
    amount: format(row.principalPaise),
    totalDebit: format(BigInt(row.principalPaise) + BigInt(row.feePaise)),
    currency: "INR",
    status: row.status,
    reconciliation_required: Boolean(row.reconciliationRequired),
    developmentUnfunded: true,
    providerReference: row.providerReference || null,
    utr: row.utr || null,
  };
}

// Viewing an existing receipt never needs a provider or an execution policy.
export async function readDevelopmentReceipt({ userId, payoutId: id }, db = pool) {
  payoutId(userId);
  payoutId(id);
  const [[row]] = await db.execute(
    `SELECT CAST(id AS CHAR) AS id, request_id AS requestId,
      CAST(amount_paise AS CHAR) AS principalPaise, CAST(fee_paise AS CHAR) AS feePaise,
      status, reconciliation_required AS reconciliationRequired,
      provider_reference AS providerReference, utr
     FROM dmt_dev_unfunded_payouts
     WHERE id=CAST(? AS UNSIGNED) AND user_id=CAST(? AS UNSIGNED)`,
    [id, userId],
  );
  if (!row) throw invalid("Development payout not found");
  return publicRecord(row);
}

function evidenceReference(outcome) {
  return (
    "nixasoft:" +
    createHash("sha256").update(JSON.stringify(outcome)).digest("hex")
  );
}

export function createDevelopmentPayoutService({
  db = pool,
  env = process.env,
  provider,
  policyForMode,
  currentTerms = currentPayoutTerms,
  recipientEvidence = currentRecipientEvidence,
}) {
  if (!developmentPayoutSettings(env) || !provider) return null;
  async function transaction(work) {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async function confirm({
    userId,
    quoteId,
    fingerprint,
    idempotencyKey,
    mode,
    dispatchDetails,
  }) {
    payoutId(userId);
    quoteCredentials(quoteId, fingerprint);
    validateIdempotencyKey(idempotencyKey);
    const policy = policyForMode(mode);
    if (!policy || policy.mode !== mode)
      throw conflict("Payout mode unavailable", "PAYOUT_POLICY_BLOCKED");
    const payloadHash = hashIdempotencyPayload({
      operation: "PAYOUT",
      quoteId,
      fingerprint,
    });
    const row = await transaction(async (connection) => {
      // The payer is taken from the authenticated route, never from the request body.
      const [[owner]] = await connection.execute(
        "SELECT id FROM users WHERE id=CAST(? AS UNSIGNED) FOR UPDATE",
        [userId],
      );
      if (!owner) throw invalid("Payer not found");
      const [[prior]] = await connection.execute(
        `${select} WHERE user_id=? AND idempotency_key=?`,
        [userId, idempotencyKey],
      );
      if (prior) {
        assertIdempotencyPayloadMatches(
          { idempotency_payload_hash: prior.payloadHash },
          payloadHash,
        );
        return prior;
      }
      const [[fundedKey]] = await connection.execute(
        `SELECT 1 FROM payouts
        WHERE user_id=? AND idempotency_key=?`,
        [userId, idempotencyKey],
      );
      if (fundedKey)
        throw conflict(
          "Payout request key belongs to another transfer",
          "IDEMPOTENCY_KEY_REUSED",
        );
      const [[quote]] = await connection.execute(
        `SELECT CAST(beneficiary_id AS CHAR) AS beneficiaryId,
        CAST(scheme_id AS CHAR) AS schemeId, CAST(scheme_version_id AS CHAR) AS schemeVersionId,
        snapshot, fingerprint, expires_at<=UTC_TIMESTAMP(3) AS expired
        FROM payout_quotes WHERE id=? AND user_id=? FOR SHARE`,
        [quoteId, userId],
      );
      if (!quote || Number(quote.expired))
        throw conflict("Payout quote expired", "PAYOUT_QUOTE_EXPIRED");
      const snapshot =
        typeof quote.snapshot === "string"
          ? JSON.parse(quote.snapshot)
          : quote.snapshot;
      if (
        !snapshot?.recipientId ||
        snapshot.fundingMode !== "DEVELOPMENT_TEST" ||
        !snapshot.enteredAmountPaise ||
        snapshot.transferMode !== mode ||
        fingerprint !== quote.fingerprint ||
        payoutQuoteFingerprint(quoteId, snapshot) !== fingerprint ||
        snapshot.schemeId !== quote.schemeId ||
        snapshot.schemeVersionId !== quote.schemeVersionId
      )
        throw conflict("Payout quote changed", "PAYOUT_QUOTE_CHANGED");
      const [[used]] = await connection.execute(
        "SELECT 1 FROM payouts WHERE quote_id=?",
        [quoteId],
      );
      if (used)
        throw conflict("Payout quote already used", "PAYOUT_QUOTE_USED");
      const [[developmentUsed]] = await connection.execute(
        "SELECT 1 FROM dmt_dev_unfunded_payouts WHERE quote_id=?",
        [quoteId],
      );
      if (developmentUsed)
        throw conflict("Payout quote already used", "PAYOUT_QUOTE_USED");
      try {
        await connection.execute(
          `INSERT INTO dmt_payout_request_claims (user_id,idempotency_key,quote_id,funding_mode)
          VALUES (?,?,?,'DEVELOPMENT_TEST')`,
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
      const terms = await currentTerms(
        connection,
        {
          userId,
          beneficiaryId: quote.beneficiaryId,
          principalPaise: snapshot.enteredAmountPaise,
        },
        policy,
      );
      const { fundingMode: _fundingMode, ...pricedSnapshot } = snapshot;
      if (
        hashIdempotencyPayload(terms) !== hashIdempotencyPayload(pricedSnapshot)
      )
        throw conflict("Payout quote changed", "PAYOUT_QUOTE_CHANGED");
      const [[recipient]] = await connection.execute(
        `SELECT number_fingerprint FROM dmt_saved_recipient_numbers
        WHERE id=? AND payer_id=? FOR SHARE`,
        [terms.recipientId, userId],
      );
      if (!recipient) throw invalid("Saved recipient unavailable");
      let contact;
      try {
        contact = validateDmtDispatchDetails({
          payerId: userId,
          numberFingerprint: recipient.number_fingerprint,
          ...dispatchDetails,
        });
      } catch {
        throw invalid("Payout recipient contact or location is invalid");
      }
      const [[bank]] = await connection.execute(
        `SELECT b.*, CAST(b.recipient_id AS CHAR) AS recipientId
        FROM payout_beneficiaries b WHERE b.id=? AND b.user_id=? AND b.status='ACTIVE' FOR SHARE`,
        [quote.beneficiaryId, userId],
      );
      const evidenceId =
        bank &&
        (await recipientEvidence(connection, userId, bank, { lock: true }));
      if (
        !bank ||
        bank.gateway !== "PAYTEAM_LOCAL_BANK" ||
        bank.recipientId !== terms.recipientId ||
        bank.verification_status !== "VERIFIED" ||
        evidenceId !== terms.verificationEvidenceId
      ) {
        throw conflict("Verified bank details changed", "DMT_BANK_UNVERIFIED");
      }
      const [[accepted]] = await connection.execute(
        `SELECT account_holder_name FROM dmt_verification_acceptances WHERE evidence_id=?`,
        [evidenceId],
      );
      if (
        !accepted?.account_holder_name ||
        !bank.bank_catalogue_name ||
        !bank.bank_ifsc_code
      )
        throw unavailable("Verified bank details unavailable");
      const requestId = randomUUID();
      const [inserted] = await connection.execute(
        `INSERT INTO dmt_dev_unfunded_payouts
        (user_id,beneficiary_id,quote_id,quote_fingerprint,request_id,idempotency_key,idempotency_payload_hash,amount_paise,fee_paise)
        VALUES (?,?,?,?,?,?,?,?,?)`,
        [
          userId,
          quote.beneficiaryId,
          quoteId,
          fingerprint,
          requestId,
          idempotencyKey,
          payloadHash,
          terms.principalPaise,
          terms.feePaise,
        ],
      );
      const id = String(inserted.insertId);
      const command = {
        ...contact,
        requestId,
        amount: format(terms.principalPaise),
        accountNumber: decryptAccountNumber(bank.bank_account_ciphertext),
        ifscCode: bank.bank_ifsc_code,
        beneficiaryName: accepted.account_holder_name,
        bankName: bank.bank_catalogue_name,
        transferMode: mode,
      };
      await connection.execute(
        `UPDATE dmt_dev_unfunded_payouts SET command_ciphertext=? WHERE id=?`,
        [encryptDmtDispatchDetails(id, command), id],
      );
      const [[saved]] = await connection.execute(`${select} WHERE id=?`, [id]);
      return saved;
    });
    await dispatch(row.id);
    return read({ userId, payoutId: row.id });
  }

  async function dispatch(id) {
    const command = await transaction(async (connection) => {
      const [[row]] = await connection.execute(
        `${select} WHERE id=? FOR UPDATE`,
        [id],
      );
      if (
        !row ||
        row.status !== "PENDING" ||
        row.dispatchState !== "READY" ||
        !row.commandCiphertext
      )
        return null;
      const command = decryptDmtDispatchDetails(row.id, row.commandCiphertext);
      const [changed] = await connection.execute(
        `UPDATE dmt_dev_unfunded_payouts SET dispatch_state='SUBMITTING'
        WHERE id=? AND status='PENDING' AND dispatch_state='READY'`,
        [id],
      );
      return changed.affectedRows === 1 ? command : null;
    });
    if (!command) return;
    let outcome;
    try {
      outcome = await provider.initiate(command);
    } catch {
      outcome = { requestId: command.requestId, status: "UNKNOWN" };
    }
    const status =
      outcome?.requestId === command.requestId &&
      ["SUCCESS", "FAILED", "PENDING"].includes(outcome.status)
        ? outcome.status
        : "UNKNOWN";
    await transaction(async (connection) => {
      const [[row]] = await connection.execute(
        `${select} WHERE id=? FOR UPDATE`,
        [id],
      );
      if (!row || row.dispatchState !== "SUBMITTING") return;
      await connection.execute(
        `UPDATE dmt_dev_unfunded_payouts SET status=?, dispatch_state=?, reconciliation_required=?,
        provider_reference=?, utr=?, evidence_reference=? WHERE id=? AND dispatch_state='SUBMITTING'`,
        [
          status === "PENDING" ? "PENDING" : status,
          status === "PENDING"
            ? "WAITING"
            : status === "UNKNOWN"
              ? "SUBMITTING"
              : "CLOSED",
          status === "UNKNOWN" ? 1 : 0,
          outcome?.providerReference || null,
          outcome?.utr || null,
          status === "SUCCESS" || status === "FAILED"
            ? evidenceReference(outcome)
            : null,
          id,
        ],
      );
      await connection.execute(
        `INSERT INTO dmt_dev_unfunded_payout_events
        (payout_id,previous_status,new_status,evidence_reference) VALUES (?,?,?,?)`,
        [
          id,
          row.status,
          status,
          evidenceReference(
            outcome || { status: "UNKNOWN", requestId: command.requestId },
          ),
        ],
      );
    });
  }

  async function reconcile({
    adminId,
    requestId,
    amount,
    status,
    evidenceReference: reference,
    utr,
  }) {
    payoutId(adminId);
    if (
      typeof requestId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(requestId) ||
      !["SUCCESS", "FAILED"].includes(status) ||
      typeof reference !== "string" ||
      !/^[A-Za-z0-9._:/-]{8,128}$/.test(reference) ||
      (utr != null &&
        (typeof utr !== "string" || !/^[A-Za-z0-9_-]{4,64}$/.test(utr)))
    ) {
      throw invalid(
        "A confirmed dashboard outcome and evidence reference are required",
      );
    }
    return transaction(async (connection) => {
      const [[row]] = await connection.execute(
        `${select} WHERE request_id=? FOR UPDATE`,
        [requestId],
      );
      if (!row || amount !== format(row.principalPaise))
        throw conflict(
          "Payout reference or amount does not match",
          "PAYOUT_OUTCOME_CONFLICT",
        );
      if (
        row.status === status &&
        row.dispatchState === "CLOSED" &&
        row.evidenceReference === reference
      )
        return publicRecord(row);
      if (
        !["PENDING", "UNKNOWN"].includes(row.status) ||
        !["SUBMITTING", "WAITING"].includes(row.dispatchState)
      ) {
        throw conflict(
          "Payout outcome conflicts with recorded status",
          "PAYOUT_OUTCOME_CONFLICT",
        );
      }
      const [changed] = await connection.execute(
        `UPDATE dmt_dev_unfunded_payouts SET status=?,dispatch_state='CLOSED',
        reconciliation_required=0,evidence_reference=?,utr=COALESCE(?,utr)
        WHERE id=? AND dispatch_state IN ('SUBMITTING','WAITING')`,
        [status, reference, utr || null, row.id],
      );
      if (changed.affectedRows !== 1)
        throw unavailable("Development payout reconciliation did not persist");
      await connection.execute(
        `INSERT INTO dmt_dev_unfunded_payout_events
        (payout_id,actor_user_id,previous_status,new_status,evidence_reference) VALUES (?,?,?,?,?)`,
        [row.id, adminId, row.status, status, reference],
      );
      return publicRecord({
        ...row,
        status,
        dispatchState: "CLOSED",
        reconciliationRequired: false,
        evidenceReference: reference,
        utr: utr || row.utr,
      });
    });
  }

  function read(input) {
    return readDevelopmentReceipt(input, db);
  }

  async function readByKey({ userId, idempotencyKey }) {
    payoutId(userId);
    validateIdempotencyKey(idempotencyKey);
    const [[row]] = await db.execute(
      `${select} WHERE user_id=? AND idempotency_key=?`,
      [userId, idempotencyKey],
    );
    return row ? publicRecord(row) : null;
  }

  async function sweep() {
    const [ready] =
      await db.execute(`SELECT CAST(id AS CHAR) AS id FROM dmt_dev_unfunded_payouts
      WHERE status='PENDING' AND dispatch_state='READY' ORDER BY id LIMIT 20`);
    for (const { id } of ready) await dispatch(id);
    // A started request is never resent. Its unknown outcome needs dashboard reconciliation.
    await db.execute(`UPDATE dmt_dev_unfunded_payouts SET status='UNKNOWN',reconciliation_required=1
      WHERE status='PENDING' AND dispatch_state='SUBMITTING' AND updated_at<UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE`);
  }

  return Object.freeze({ confirm, read, readByKey, reconcile, sweep });
}
