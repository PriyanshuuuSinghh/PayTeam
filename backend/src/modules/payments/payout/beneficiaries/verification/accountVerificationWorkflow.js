import { randomUUID } from "node:crypto";
import {
  decryptAccountNumber,
  fingerprintPayoutBankDestination,
} from "../../../../kyc/bank-details/bankAccountEncryption.js";
import { conflict, notConfigured, unavailable } from "../../../payment.errors.js";
import { hashIdempotencyPayload } from "../../../paymentIdempotency.js";
import { payoutId } from "../../transfer/payoutTerms.js";
import {
  currentRecipientEvidence,
  verificationDestinationFingerprint,
} from "../../recipients/recipientAccess.js";
import { createAccountVerificationProvider } from "./accountVerificationProvider.js";
import { approvedDmtNixasoftExecution } from "../../providers/nixasoft/dmtNixasoftAdapter.js";
import { requireFinancialKyc } from "../../../../kyc/financialEligibility.js";
import { resolveCustomerScheme } from "../../../../scheme-management/schemeResolution.js";
import { resolvePublishedTransferPricing } from "../../../../scheme-management/transferPricing.service.js";

const terminal = new Set(["VERIFIED", "FAILED"]);
const decimalPaise = (value) => {
  const raw = String(value ?? "");
  if (!/^\d+\.\d{2}$/.test(raw)) throw unavailable("Wallet balance is invalid");
  const [whole, fraction] = raw.split(".");
  return BigInt(whole) * 100n + BigInt(fraction);
};
const walletDecimal = (paise) =>
  `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
const selectJob = `SELECT CAST(attempt_id AS CHAR) AS id, request_id AS requestId, state,
  submission_deadline <= UTC_TIMESTAMP(3) AS expired, provider_reference AS providerReference,
  evidence_reference AS evidenceReference, outcome_hash AS outcomeHash
  FROM dmt_verification_jobs WHERE attempt_id=?`;

async function event(connection, id, state, reason) {
  await connection.execute(
    "INSERT INTO dmt_verification_events (attempt_id,state,reason) VALUES (?,?,?)",
    [id, state, reason],
  );
}

async function transition(connection, job, state, reason, result) {
  const [update] = await connection.execute(
    `UPDATE dmt_verification_jobs
    SET state=?, provider_reference=COALESCE(?,provider_reference), evidence_reference=?, outcome_hash=?
    WHERE attempt_id=? AND state=?`,
    [
      state,
      result?.providerReference ?? null,
      result?.evidenceReference ?? null,
      result ? hashIdempotencyPayload(result) : null,
      job.id,
      job.state,
    ],
  );
  if (update.affectedRows !== 1)
    throw unavailable("Verification state update was not recorded");
  await event(connection, job.id, state, reason);
  return state;
}

async function recoverSubmission(connection, attemptId) {
  const [[job]] = await connection.execute(selectJob + " FOR UPDATE", [
    attemptId,
  ]);
  if (job?.state === "SUBMITTED" && Number(job.expired)) {
    return transition(
      connection,
      job,
      "UNKNOWN",
      "SUBMISSION_DEADLINE_ELAPSED",
    );
  }
  return job?.state ?? null;
}

export async function recoverExpiredRecipientSubmissions(
  connection,
  payerId,
  recipientId,
) {
  const [expired] = await connection.execute(
    `SELECT CAST(a.id AS CHAR) AS id FROM payout_beneficiaries b
    JOIN dmt_account_verification_attempts a ON a.beneficiary_id=b.id AND a.user_id=b.user_id
    JOIN dmt_verification_jobs j ON j.attempt_id=a.id
    WHERE b.user_id=? AND b.recipient_id=? AND j.state='SUBMITTED' AND j.submission_deadline <= UTC_TIMESTAMP(3)
    ORDER BY a.id`,
    [payerId, recipientId],
  );
  for (const row of expired) await recoverSubmission(connection, row.id);
}

async function readSource(connection, attemptId) {
  const [[row]] = await connection.execute(
    `SELECT CAST(a.user_id AS CHAR) AS userId, CAST(a.beneficiary_id AS CHAR) AS beneficiaryId,
    a.destination_fingerprint AS destinationFingerprint, q.id AS quoteId, q.fingerprint,
    q.expires_at <= UTC_TIMESTAMP(3) AS expired, CAST(COALESCE(q.recipient_id,a.direct_recipient_id) AS CHAR) AS recipientId,
    a.direct_catalogue_bank_id AS catalogueBankId, a.direct_bank_ifsc_code AS ifscCode
    FROM dmt_account_verification_attempts a LEFT JOIN dmt_account_verification_quotes q ON q.id=a.quote_id
    WHERE a.id=?`,
    [attemptId],
  );
  if (!row) throw unavailable("Verification source is unavailable");
  return row;
}

async function lockedDestination(
  connection,
  source,
  verificationStatus = "NOT_VERIFIED",
) {
  const [[row]] = await connection.execute(
    `SELECT CAST(id AS CHAR) AS id, CAST(recipient_id AS CHAR) AS recipientId,
    gateway, provider_beneficiary_reference, bank_ifsc_code,
    bank_account_ciphertext, bank_catalogue_id, bank_catalogue_name, display_name, status, verification_status FROM payout_beneficiaries
    WHERE id=? AND user_id=? AND recipient_id=? FOR UPDATE`,
    [source.beneficiaryId, source.userId, source.recipientId],
  );
  if (
    row?.gateway !== "PAYTEAM_LOCAL_BANK" ||
    row.status !== "ACTIVE" ||
    row.verification_status !== verificationStatus ||
    verificationDestinationFingerprint(row) !== source.destinationFingerprint
  )
    return null;
  if (
    source.quoteId === null &&
    (row.bank_catalogue_id !== source.catalogueBankId ||
      row.bank_ifsc_code !== source.ifscCode)
  )
    return null;
  return row;
}

function destinationAccount(source, bank) {
  try {
    const accountNumber = decryptAccountNumber(bank.bank_account_ciphertext);
    const catalogue =
      bank.bank_catalogue_id === null
        ? undefined
        : {
            id: bank.bank_catalogue_id,
            name: bank.bank_catalogue_name,
            holder: bank.display_name,
          };
    if (
      fingerprintPayoutBankDestination(
        source.userId,
        source.recipientId,
        bank.bank_ifsc_code,
        accountNumber,
        catalogue,
      ) !== bank.provider_beneficiary_reference
    )
      throw Error();
    return accountNumber;
  } catch {
    throw unavailable(
      "Verification destination encryption could not be validated",
    );
  }
}

function timed(operation, timeoutMs) {
  let timer;
  return Promise.race([
    Promise.resolve().then(operation),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Verification adapter timeout")),
        timeoutMs,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createAccountVerificationWorkflow({
  db,
  transaction,
  execution,
  revalidate,
  requireVerificationScheme,
}) {
  // Default production composition has no execution policy, provider or worker.
  const provider =
    execution &&
    (execution === approvedDmtNixasoftExecution ||
      process.env.APP_ENV === "test")
      ? createAccountVerificationProvider(execution.adapter)
      : null;
  const timeoutMs = execution?.timeoutMs ?? 1000;
  function requireExecution() {
    if (
      !provider ||
      typeof execution.eligible !== "function" ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 30000
    ) {
      throw notConfigured("Account verification execution");
    }
  }
  function requireEligibility(terms) {
    if (execution.eligible(terms) !== true)
      throw conflict(
        "Verification eligibility is not approved",
        "ACCOUNT_VERIFICATION_INELIGIBLE",
      );
  }
  async function queue(connection, attempt, terms) {
    if (!provider) return attempt.status;
    requireExecution();
    const [[existing]] = await connection.execute(selectJob, [
      attempt.attemptId,
    ]);
    if (existing) return existing.state;
    requireEligibility(terms);
    const requestId = randomUUID();
    const pricing = attempt.quoteId
      ? terms.pricing
      : await (async () => {
          const { effectiveScheme } = await resolveCustomerScheme(
            terms.payerId,
            connection,
            { activeOnly: true, lock: true },
          );
          return resolvePublishedTransferPricing(
            connection,
            effectiveScheme.id,
            { service: "ACCOUNT_VERIFY" },
            { lock: true },
          );
        })();
    await connection.execute(
      "INSERT INTO dmt_verification_jobs (attempt_id, request_id, state) VALUES (?,?,'QUEUED')",
      [attempt.attemptId, requestId],
    );
    await connection.execute(
      `INSERT INTO dmt_verification_fee_events
      (attempt_id,kind,payer_id,quoted_charge_paise,scheme_version_id,waived_dev)
      VALUES (?,'RESERVATION_PLANNED',?,?,?,?)`,
      [
        attempt.attemptId,
        terms.feePayerId ?? terms.payerId,
        pricing.chargePaise,
        pricing.versionId,
        0,
      ],
    );
    await event(connection, attempt.attemptId, "QUEUED", "CONFIRMED");
    return "QUEUED";
  }

  async function saveResult(attemptId, result) {
    return transaction(async (connection) => {
      const [[job]] = await connection.execute(selectJob + " FOR UPDATE", [
        attemptId,
      ]);
      if (!job || job.state === "QUEUED")
        throw conflict(
          "No verification submission started",
          "VERIFICATION_NOT_SUBMITTED",
        );
      if (terminal.has(job.state)) {
        if (
          !result ||
          job.outcomeHash === hashIdempotencyPayload(result) ||
          !terminal.has(result.status)
        )
          return job.state;
        throw conflict(
          "Conflicting final verification outcome",
          "VERIFICATION_OUTCOME_CONFLICT",
        );
      }
      const state = result?.status ?? "UNKNOWN";
      if (
        (job.state === "UNKNOWN" && state === "SUBMITTED") ||
        (job.state === state &&
          (!result || job.outcomeHash === hashIdempotencyPayload(result)))
      )
        return job.state;
      if (
        job.providerReference &&
        result?.providerReference &&
        job.providerReference !== result.providerReference
      ) {
        throw conflict(
          "Verification provider reference changed",
          "VERIFICATION_OUTCOME_CONFLICT",
        );
      }
      if (state === "VERIFIED") {
        const source = await readSource(connection, attemptId);
        const bank = await lockedDestination(connection, source);
        if (
          result.destinationFingerprint !== source.destinationFingerprint ||
          !bank
        ) {
          return transition(connection, job, "UNKNOWN", "DESTINATION_CHANGED");
        }
        try {
          destinationAccount(source, bank);
        } catch {
          return transition(connection, job, "UNKNOWN", "DESTINATION_CHANGED");
        }
        const validUntil = result.validUntil.slice(0, -1).replace("T", " ");
        const [proof] = await connection.execute(
          `INSERT INTO dmt_verification_acceptances
          (attempt_id,account_holder_name,valid_until) SELECT ?,?,? WHERE ? > UTC_TIMESTAMP(3)`,
          [attemptId, result.accountHolderName, validUntil, validUntil],
        );
        if (proof.affectedRows !== 1)
          return transition(connection, job, "UNKNOWN", "EVIDENCE_EXPIRED");
      }
      return transition(
        connection,
        job,
        state,
        result ? "ADAPTER_OUTCOME" : "OUTCOME_UNCERTAIN",
        result,
      );
    });
  }

  async function processAccountVerification(attemptId) {
    requireExecution();
    payoutId(attemptId);
    const command = await transaction(async (connection) => {
      const [[job]] = await connection.execute(selectJob + " FOR UPDATE", [
        attemptId,
      ]);
      if (job?.state !== "QUEUED") return null;
      const source = await readSource(connection, attemptId);
      if (Number(source.expired))
        throw conflict(
          "Account verification quote expired",
          "ACCOUNT_VERIFICATION_QUOTE_EXPIRED",
        );
      const direct = source.quoteId === null;
      if (direct) await requireVerificationScheme(connection, source.userId);
      else await requireFinancialKyc(connection, source.userId);
      const terms = direct
        ? { payerId: source.userId, catalogueBankId: source.catalogueBankId }
        : await revalidate(connection, source);
      requireEligibility(terms);
      const bank = await lockedDestination(connection, source);
      if (!bank)
        throw conflict(
          "Verification destination changed",
          "ACCOUNT_VERIFICATION_QUOTE_CHANGED",
        );
      const accountNumber = destinationAccount(source, bank);
      const [changed] = await connection.execute(
        `UPDATE dmt_verification_jobs SET state='SUBMITTED',
        submission_deadline=TIMESTAMPADD(SECOND,30,UTC_TIMESTAMP(3)) WHERE attempt_id=? AND state='QUEUED'
        AND (? OR EXISTS (SELECT 1 FROM dmt_account_verification_quotes WHERE id=? AND expires_at > UTC_TIMESTAMP(3)))`,
        [attemptId, Number(direct), source.quoteId],
      );
      if (changed.affectedRows !== 1)
        throw conflict(
          "Account verification quote expired",
          "ACCOUNT_VERIFICATION_QUOTE_EXPIRED",
        );
      await event(
        connection,
        attemptId,
        "SUBMITTED",
        "SUBMISSION_MAY_HAVE_STARTED",
      );
      return {
        requestId: job.requestId,
        destinationFingerprint: source.destinationFingerprint,
        accountNumber,
        ifscCode: bank.bank_ifsc_code,
      };
    });
    if (!command) return null;
    let result;
    try {
      result = await timed(() => provider.submit(command), timeoutMs);
    } catch {
      return saveResult(attemptId, null);
    }
    return saveResult(attemptId, result);
  }

  async function decideDmtVerification({
    userId,
    beneficiaryId,
    attemptId,
    decision,
  }) {
    payoutId(userId);
    payoutId(beneficiaryId);
    payoutId(attemptId);
    if (!["accept", "decline"].includes(decision))
      throw conflict(
        "Invalid verification decision",
        "DMT_VERIFICATION_UNAVAILABLE",
      );
    return transaction(async (connection) => {
      const [[owner]] = await connection.execute(
        `SELECT 1 FROM dmt_account_verification_attempts a
        JOIN users u ON u.id=a.user_id AND u.role_id=2 AND u.status='active'
        WHERE a.id=? AND a.user_id=? AND a.beneficiary_id=? FOR SHARE`,
        [attemptId, userId, beneficiaryId],
      );
      if (!owner) return null;
      // Wallet first, then destination, matching payout confirmation's lock order.
      const [[wallet]] = await connection.execute(
        `SELECT CAST(mainbalance AS CHAR) AS balance
        FROM user_wallets WHERE user_id=? FOR UPDATE`,
        [userId],
      );
      if (!wallet) throw unavailable("Customer wallet is not initialized");
      const [[job]] = await connection.execute(selectJob + " FOR UPDATE", [
        attemptId,
      ]);
      const [[proof]] = await connection.execute(
        `SELECT evidence_id AS evidenceId, declined_at AS declinedAt,
        valid_until <= UTC_TIMESTAMP(3) AS expired FROM dmt_verification_acceptances WHERE attempt_id=? FOR UPDATE`,
        [attemptId],
      );
      const blocked = () =>
        conflict(
          "Verification details are unavailable",
          "DMT_VERIFICATION_UNAVAILABLE",
        );
      const [[newer]] = await connection.execute(
        `SELECT 1 AS newer FROM dmt_account_verification_attempts
        WHERE user_id=? AND beneficiary_id=? AND id>? LIMIT 1`,
        [userId, beneficiaryId, attemptId],
      );
      if (newer) throw blocked();
      if (job?.state !== "VERIFIED" || !job.evidenceReference || !proof)
        throw blocked();
      if (proof.declinedAt) {
        if (decision === "decline") return { status: "DECLINED" };
        throw blocked();
      }
      const source = await readSource(connection, attemptId);
      const bank = await lockedDestination(
        connection,
        source,
        proof.evidenceId ? "VERIFIED" : "NOT_VERIFIED",
      );
      if (!bank) throw blocked();
      destinationAccount(source, bank);
      if (proof.evidenceId) {
        if (decision !== "accept") throw blocked();
        const currentEvidenceId = await currentRecipientEvidence(
          connection,
          userId,
          bank,
          { lock: true },
        );
        if (currentEvidenceId !== String(proof.evidenceId)) throw blocked();
        return { status: "VERIFIED" };
      }
      // The temporary offer must still be live when the payer first accepts it.
      // Once acceptance links durable evidence, that offer expiry no longer
      // invalidates the accepted destination proof.
      if (Number(proof.expired)) throw blocked();
      if (decision === "decline") {
        const [declined] = await connection.execute(
          `UPDATE dmt_verification_acceptances SET declined_at=UTC_TIMESTAMP(3)
          WHERE attempt_id=? AND evidence_id IS NULL AND declined_at IS NULL`,
          [attemptId],
        );
        if (declined.affectedRows !== 1) throw blocked();
        await event(connection, attemptId, "VERIFIED", "PAYER_DECLINED");
        return { status: "DECLINED" };
      }
      // Only a new acceptance can charge the payer and create durable evidence.
      requireExecution();
      await requireVerificationScheme(connection, userId);
      const [[fee]] = await connection.execute(
        `SELECT CAST(quoted_charge_paise AS CHAR) AS amount,
        CAST(scheme_version_id AS CHAR) AS schemeVersionId, waived_dev AS waivedDev FROM dmt_verification_fee_events
        WHERE attempt_id=? AND kind='RESERVATION_PLANNED' AND payer_id=? FOR UPDATE`,
        [attemptId, userId],
      );
      // Historical provider attempts had no priced fee plan. Never back-charge
      // them or infer an amount from today's scheme rate.
      if (fee?.waivedDev) throw conflict("A new paid verification is required", "DMT_VERIFICATION_UNAVAILABLE");
      if (fee?.schemeVersionId) {
        const amount = BigInt(fee.amount);
        const before = decimalPaise(wallet.balance);
        if (amount > before)
          throw conflict(
            "Insufficient wallet balance for bank verification",
            "DMT_VERIFICATION_INSUFFICIENT_FUNDS",
          );
        if (amount > 0n) {
          const after = before - amount;
          const [walletChange] = await connection.execute(
            `UPDATE user_wallets SET mainbalance=?
            WHERE user_id=? AND mainbalance=CAST(? AS DECIMAL(18,2))`,
            [walletDecimal(after), userId, walletDecimal(before)],
          );
          if (walletChange.affectedRows !== 1)
            throw unavailable(
              "Bank verification wallet debit was not recorded",
            );
          const [ledger] = await connection.execute(
            `INSERT INTO wallet_ledger_entries
            (user_id,wallet_balance_type,entry_type,amount,balance_before,balance_after,
              verification_attempt_id,idempotency_key,reason)
            VALUES (?,'MAIN','DEBIT',?,?,?,?,?,'DMT_ACCOUNT_VERIFICATION')`,
            [
              userId,
              walletDecimal(amount),
              walletDecimal(before),
              walletDecimal(after),
              attemptId,
              `dmt-verification:${attemptId}`,
            ],
          );
          if (ledger.affectedRows !== 1)
            throw unavailable(
              "Bank verification wallet ledger was not recorded",
            );
        }
        const [charged] = await connection.execute(
          `INSERT INTO dmt_verification_fee_events
          (attempt_id,kind,payer_id,quoted_charge_paise,scheme_version_id,waived_dev)
          VALUES (?,?,?,?,?,?)`,
          [
            attemptId,
            "CHARGED",
            userId,
            fee.amount,
            fee.schemeVersionId,
            0,
          ],
        );
        if (charged.affectedRows !== 1)
          throw unavailable("Bank verification fee was not recorded");
      }
      const [inserted] = await connection.execute(
        `INSERT INTO dmt_destination_verification_evidence
        (beneficiary_id,payer_id,recipient_id,destination_fingerprint,evidence_reference,valid_until)
        SELECT ?,?,?,?,?,valid_until FROM dmt_verification_acceptances WHERE attempt_id=?
          AND evidence_id IS NULL AND declined_at IS NULL AND valid_until > UTC_TIMESTAMP(3)`,
        [
          beneficiaryId,
          userId,
          source.recipientId,
          source.destinationFingerprint,
          job.evidenceReference,
          attemptId,
        ],
      );
      if (inserted.affectedRows !== 1) throw blocked();
      const [accepted] = await connection.execute(
        `UPDATE dmt_verification_acceptances SET evidence_id=LAST_INSERT_ID()
        WHERE attempt_id=? AND evidence_id IS NULL AND declined_at IS NULL`,
        [attemptId],
      );
      if (accepted.affectedRows !== 1) throw blocked();
      const [update] = await connection.execute(
        `UPDATE payout_beneficiaries SET verification_status='VERIFIED'
        WHERE id=? AND user_id=? AND verification_status='NOT_VERIFIED'`,
        [beneficiaryId, userId],
      );
      if (update.affectedRows !== 1) throw blocked();
      await event(connection, attemptId, "VERIFIED", "PAYER_ACCEPTED");
      return { status: "VERIFIED" };
    });
  }

  async function recoverAccountVerification(attemptId) {
    requireExecution();
    payoutId(attemptId);
    return transaction((connection) =>
      recoverSubmission(connection, attemptId),
    );
  }

  async function reconcileAccountVerification(attemptId) {
    requireExecution();
    payoutId(attemptId);
    const command = await transaction(async (connection) => {
      const [[job]] = await connection.execute(selectJob, [attemptId]);
      if (job?.state !== "UNKNOWN" && job?.state !== "SUBMITTED") return null;
      const source = await readSource(connection, attemptId);
      return {
        requestId: job.requestId,
        destinationFingerprint: source.destinationFingerprint,
        providerReference: job.providerReference,
      };
    });
    if (!command) return null;
    let result;
    try {
      result = await timed(() => provider.status(command), timeoutMs);
    } catch {
      return saveResult(attemptId, null);
    }
    return saveResult(attemptId, result);
  }

  async function voidUnsubmittedVerificationFeePlan(attemptId) {
    requireExecution();
    payoutId(attemptId);
    return transaction(async (connection) => {
      const [[job]] = await connection.execute(selectJob + " FOR UPDATE", [
        attemptId,
      ]);
      if (job?.state !== "QUEUED") return false;
      if (!(await readSource(connection, attemptId)).quoteId) return false;
      const [voided] = await connection.execute(
        `INSERT INTO dmt_verification_fee_events
        (attempt_id,kind,payer_id,quoted_charge_paise,scheme_version_id,waived_dev)
        SELECT attempt_id,'RESERVATION_VOIDED',payer_id,quoted_charge_paise,scheme_version_id,waived_dev FROM dmt_verification_fee_events
        WHERE attempt_id=? AND kind='RESERVATION_PLANNED'`,
        [attemptId],
      );
      if (voided.affectedRows !== 1)
        throw unavailable("Verification fee plan could not be voided");
      await transition(
        connection,
        job,
        "FAILED",
        "CANCELLED_BEFORE_SUBMISSION",
      );
      return true;
    });
  }

  return {
    queue,
    async getWorkflowStatus(attemptId, connection = db) {
      const [[job]] = await connection.execute(selectJob, [attemptId]);
      return job?.state;
    },
    processAccountVerification,
    recoverAccountVerification,
    reconcileAccountVerification,
    voidUnsubmittedVerificationFeePlan,
    decideDmtVerification,
  };
}
