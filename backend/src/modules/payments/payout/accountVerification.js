import { randomUUID } from "node:crypto";
import { requireFinancialKyc } from "../../kyc/financialEligibility.js";
import ApiError from "../../../utils/ApiError.js";
import { resolveCustomerScheme } from "../../scheme-management/schemeResolution.js";
import {
  hasActivePublishedDmt,
  resolvePublishedTransferPricing,
} from "../../scheme-management/transferPricing.service.js";
import { conflict, invalid, unavailable } from "../payment.errors.js";
import {
  hashIdempotencyPayload,
  validateIdempotencyKey,
} from "../paymentIdempotency.js";
import {
  decryptAccountNumber,
  encryptAccountNumber,
  fingerprintPayoutBankDestination,
  fingerprintSavedBankIdentity,
} from "../../kyc/bank-details/bankAccountEncryption.js";
import { payoutId, quoteCredentials, safeBeneficiary } from "./payoutTerms.js";
import {
  currentRecipientEvidence,
  recipientNumberFingerprint,
  verificationDestinationFingerprint,
} from "./recipientAccess.js";
import { createAccountVerificationWorkflow } from "./accountVerificationWorkflow.js";
import {
  canAffordVerificationFee,
  developmentVerificationFeeWaiver,
} from "./dmtVerificationBilling.js";

export const LOCAL_BANK_DESTINATION = "PAYTEAM_LOCAL_BANK";
const missing = (resource) =>
  new ApiError(404, `${resource} not found`, [], "NOT_FOUND");
const changed = () =>
  conflict(
    "Account verification destination or pricing changed",
    "ACCOUNT_VERIFICATION_QUOTE_CHANGED",
  );
const expired = () =>
  conflict(
    "Account verification quote expired",
    "ACCOUNT_VERIFICATION_QUOTE_EXPIRED",
  );
const keyReused = () =>
  conflict(
    "Idempotency-Key was already used with a different quote",
    "IDEMPOTENCY_KEY_REUSED",
  );
const attemptFields =
  "CAST(id AS CHAR) AS attemptId, quote_id AS quoteId, status";
const bankSummary =
  "CAST(b.id AS CHAR) AS id, b.masked_account_reference, b.status, b.verification_status";

function savedBank(row) {
  if (row.status !== "ACTIVE")
    throw conflict(
      "Beneficiary destination is unavailable",
      "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE",
    );
  return safeBeneficiary(row);
}

async function findHistoricalBank(
  connection,
  userId,
  recipientId,
  ifscCode,
  accountNumber,
  maskedAccount,
) {
  const [candidates] = await connection.execute(
    `SELECT ${bankSummary}, b.bank_account_ciphertext
    FROM payout_beneficiaries b WHERE b.user_id=? AND b.recipient_id=? AND b.gateway=?
    AND b.bank_ifsc_code=? AND b.masked_account_reference=?
    ORDER BY (b.status='ACTIVE') DESC, b.id`,
    [userId, recipientId, LOCAL_BANK_DESTINATION, ifscCode, maskedAccount],
  );
  // A masked suffix narrows the search. Only the decrypted account proves an exact match.
  try {
    return candidates.find(
      (row) =>
        decryptAccountNumber(row.bank_account_ciphertext) === accountNumber,
    );
  } catch {
    throw unavailable("Bank destination storage is unavailable");
  }
}

function quoteFingerprint(id, terms) {
  return hashIdempotencyPayload({ event: "ACCOUNT_VERIFY", id, ...terms });
}

async function verificationSchemeEnabled(
  connection,
  userId,
  { lock = false } = {},
) {
  try {
    const { effectiveScheme } = await resolveCustomerScheme(
      userId,
      connection,
      { activeOnly: true, lock },
    );
    return hasActivePublishedDmt(connection, effectiveScheme.id, { lock });
  } catch (error) {
    if (["NOT_FOUND", "SERVICE_UNAVAILABLE"].includes(error.code)) return false;
    throw error;
  }
}

async function requireVerificationScheme(connection, userId) {
  await requireFinancialKyc(connection, userId);
  if (!(await verificationSchemeEnabled(connection, userId, { lock: true }))) {
    throw conflict(
      "Bank verification is unavailable under your current DMT scheme",
      "DMT_VERIFICATION_SCHEME_UNAVAILABLE",
    );
  }
}

async function currentTerms(
  connection,
  userId,
  beneficiaryId,
  { lockDestination = false } = {},
) {
  const { effectiveScheme } = await resolveCustomerScheme(userId, connection, {
    activeOnly: true,
    lock: true,
  });
  const [[destination]] = await connection.execute(
    `SELECT b.status, b.verification_status, b.gateway, b.provider_beneficiary_reference,
    CAST(r.id AS CHAR) AS recipientId
    FROM payout_beneficiaries b JOIN dmt_saved_recipient_numbers r ON r.id=b.recipient_id AND r.payer_id=b.user_id
    WHERE b.id = CAST(? AS UNSIGNED) AND b.user_id = CAST(? AS UNSIGNED)
    FOR ${lockDestination ? "UPDATE" : "SHARE"}`,
    [beneficiaryId, userId],
  );
  if (!destination) throw missing("Beneficiary");
  if (
    destination.status !== "ACTIVE" ||
    !destination.provider_beneficiary_reference.trim()
  ) {
    throw conflict(
      "Beneficiary destination is unavailable",
      "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE",
    );
  }
  if (destination.verification_status === "VERIFIED") {
    throw conflict(
      "Beneficiary is already verified",
      "ACCOUNT_VERIFICATION_ALREADY_VERIFIED",
    );
  }
  if (destination.verification_status !== "NOT_VERIFIED") {
    throw conflict(
      "Existing verification needs a resolved outcome before retry",
      "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE",
    );
  }
  const pricing = await resolvePublishedTransferPricing(
    connection,
    effectiveScheme.id,
    { service: "ACCOUNT_VERIFY" },
    { lock: true },
  );
  return {
    payerId: userId,
    feePayerId: userId,
    beneficiaryId,
    recipientId: destination.recipientId,
    destinationFingerprint: verificationDestinationFingerprint(destination),
    pricing,
  };
}

function attemptStatus(row, replayed) {
  return {
    attemptId: row.attemptId,
    quoteId: row.quoteId,
    status: row.status,
    ...(row.status === "BLOCKED"
      ? { reason: "ACCOUNT_VERIFICATION_POLICY_BLOCKED" }
      : {}),
    ...(replayed === undefined ? {} : { replayed }),
  };
}

async function revalidate(
  connection,
  { userId, beneficiaryId, quoteId, fingerprint },
) {
  let terms;
  try {
    terms = await currentTerms(connection, userId, beneficiaryId);
  } catch (error) {
    if (
      [
        "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE",
        "ACCOUNT_VERIFICATION_ALREADY_VERIFIED",
        "TRANSFER_PRICING_UNAVAILABLE",
        "TRANSFER_PRICING_REQUIRED",
      ].includes(error.code)
    )
      throw changed();
    throw error;
  }
  if (quoteFingerprint(quoteId, terms) !== fingerprint) throw changed();
  return terms;
}

export function createAccountVerification({
  db,
  transaction,
  quoteTtlSeconds,
  execution,
}) {
  const feeWaived = developmentVerificationFeeWaiver();
  const { queue, getWorkflowStatus, ...operations } =
    createAccountVerificationWorkflow({
      db,
      transaction,
      execution,
      revalidate,
      requireVerificationScheme,
      feeWaived,
    });
  return {
    async quoteDmtVerificationFee({ userId, beneficiaryId }) {
      payoutId(userId);
      payoutId(beneficiaryId);
      return transaction(async (connection) => {
        const [[wallet]] = await connection.execute(
          "SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id=? FOR SHARE",
          [userId],
        );
        await requireVerificationScheme(connection, userId);
        const terms = await currentTerms(connection, userId, beneficiaryId);
        return {
          chargePaise: terms.pricing.chargePaise,
          schemeVersionId: terms.pricing.versionId,
          feeWaived,
          sufficientFunds:
            feeWaived ||
            canAffordVerificationFee(
              wallet?.balance,
              terms.pricing.chargePaise,
            ),
        };
      });
    },
    ...operations,
    async canRequestDmtVerification(userId) {
      payoutId(userId);
      return transaction((connection) =>
        verificationSchemeEnabled(connection, userId),
      );
    },

    async requestDmtVerification(
      {
        userId,
        beneficiaryId,
        expectedChargePaise,
        expectedSchemeVersionId,
        expectedFeeWaived,
        retryUnknown = false,
      },
      { recordOnly = true } = {},
    ) {
      payoutId(userId);
      payoutId(beneficiaryId);
      if (typeof retryUnknown !== "boolean")
        throw invalid("Invalid verification retry choice");
      return transaction(async (connection) => {
        const [[wallet]] = !recordOnly
          ? await connection.execute(
              "SELECT CAST(mainbalance AS CHAR) AS balance FROM user_wallets WHERE user_id=? FOR UPDATE",
              [userId],
            )
          : [[]];
        await requireVerificationScheme(connection, userId);
        const [[bank]] = await connection.execute(
          `SELECT b.gateway,b.provider_beneficiary_reference,b.status,b.verification_status,
          CAST(b.recipient_id AS CHAR) AS recipientId,b.bank_catalogue_id AS catalogueBankId,b.bank_ifsc_code AS ifscCode
          FROM payout_beneficiaries b JOIN dmt_saved_recipient_numbers r ON r.id=b.recipient_id AND r.payer_id=b.user_id
          WHERE b.id=? AND b.user_id=? FOR UPDATE`,
          [beneficiaryId, userId],
        );
        if (!bank) throw missing("Beneficiary");
        if (
          bank.status !== "ACTIVE" ||
          bank.gateway !== LOCAL_BANK_DESTINATION ||
          !bank.provider_beneficiary_reference ||
          !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bank.ifscCode)
        ) {
          throw conflict(
            "Beneficiary destination is unavailable",
            "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE",
          );
        }
        const destinationFingerprint = verificationDestinationFingerprint(bank);
        const eligibility = {
          payerId: userId,
          catalogueBankId: bank.catalogueBankId,
        };
        const scope = [userId, beneficiaryId, destinationFingerprint];
        const findAttempt = async () => {
          const [[attempt]] = await connection.execute(
            `SELECT ${attemptFields} FROM dmt_account_verification_attempts
            WHERE user_id=? AND beneficiary_id=? AND destination_fingerprint=? ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            scope,
          );
          return attempt;
        };
        const previous = await findAttempt();
        if (!recordOnly) {
          const terms = await currentTerms(connection, userId, beneficiaryId);
          if (
            expectedChargePaise !== undefined &&
            (expectedChargePaise !== terms.pricing.chargePaise ||
              expectedSchemeVersionId !== terms.pricing.versionId ||
              (expectedFeeWaived !== undefined &&
                expectedFeeWaived !== feeWaived))
          ) {
            throw changed();
          }
          if (
            !feeWaived &&
            !canAffordVerificationFee(
              wallet?.balance,
              terms.pricing.chargePaise,
            )
          ) {
            throw conflict(
              "Insufficient wallet balance for bank verification",
              "DMT_VERIFICATION_INSUFFICIENT_FUNDS",
            );
          }
        }
        if (previous) {
          const status =
            (await getWorkflowStatus(previous.attemptId, connection)) ??
            (recordOnly || previous.quoteId
              ? previous.status
              : await queue(connection, previous, eligibility));
          if (!retryUnknown)
            return attemptStatus({ ...previous, status }, true);
          if (recordOnly || status !== "UNKNOWN") {
            throw conflict(
              "Only an uncertain verification can be retried",
              "ACCOUNT_VERIFICATION_RETRY_UNAVAILABLE",
            );
          }
        }
        if (bank.verification_status !== "NOT_VERIFIED") {
          throw conflict(
            "Beneficiary is unavailable for a new verification request",
            "ACCOUNT_VERIFICATION_DESTINATION_UNAVAILABLE",
          );
        }
        const key = previous
          ? `dmt-bank-retry:${randomUUID()}`
          : `dmt-bank:${beneficiaryId}:${destinationFingerprint}`;
        await connection.execute(
          `INSERT INTO dmt_account_verification_attempts
          (user_id,beneficiary_id,destination_fingerprint,idempotency_key,direct_recipient_id,direct_catalogue_bank_id,direct_bank_ifsc_code)
          VALUES (?,?,?,?,?,?,?)`,
          [
            ...scope,
            key,
            bank.recipientId,
            bank.catalogueBankId,
            bank.ifscCode,
          ],
        );
        const attempt = await findAttempt();
        if (!attempt)
          throw unavailable("Bank verification request could not be saved");
        const status = recordOnly
          ? attempt.status
          : await queue(connection, attempt, eligibility);
        return attemptStatus({ ...attempt, status }, false);
      });
    },

    async listRecipientBankChoices({ userId, recipientNumber }) {
      payoutId(userId);
      const numberFingerprint = recipientNumberFingerprint(
        userId,
        recipientNumber,
      );
      return transaction(async (connection) => {
        const [rows] = await connection.execute(
          `SELECT CAST(b.id AS CHAR) AS id, CAST(r.id AS CHAR) AS recipientId,
          b.display_name, b.masked_account_reference, b.status, b.verification_status, b.gateway, b.provider_beneficiary_reference
          FROM dmt_saved_recipient_numbers r JOIN users u ON u.id=r.payer_id AND u.role_id=2 AND u.status='active'
          JOIN payout_beneficiaries b ON b.recipient_id=r.id AND b.user_id=r.payer_id
          WHERE r.payer_id=? AND r.number_fingerprint=? AND b.status='ACTIVE' AND b.verification_status='VERIFIED'`,
          [userId, numberFingerprint],
        );
        const choices = [];
        for (const row of rows) {
          const choice = safeBeneficiary(row);
          if (
            choice.masked_account_reference &&
            (await currentRecipientEvidence(connection, userId, row))
          )
            choices.push(choice);
        }
        return choices;
      });
    },

    async addBankDestination({
      userId,
      recipientNumber,
      recipientId: savedRecipientId,
      details,
      catalogueBank,
    }) {
      payoutId(userId);
      if (
        !details ||
        typeof details !== "object" ||
        Object.keys(details).length !== 2
      )
        throw invalid("Specify account number and IFSC");
      const accountNumber =
        typeof details.accountNumber === "string"
          ? details.accountNumber.trim()
          : "";
      const ifscCode =
        typeof details.ifscCode === "string"
          ? details.ifscCode.trim().toUpperCase()
          : "";
      if (
        !/^\d{9,18}$/.test(accountNumber) ||
        !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode)
      ) {
        throw invalid("Specify a valid account number and IFSC");
      }
      const byNumber = savedRecipientId === undefined;
      const key = byNumber
        ? recipientNumberFingerprint(userId, recipientNumber)
        : payoutId(savedRecipientId);
      return transaction(async (connection) => {
        const [[customer]] = await connection.execute(
          `SELECT id FROM users
          WHERE id = CAST(? AS UNSIGNED) AND role_id = 2 AND status = 'active' FOR UPDATE`,
          [userId],
        );
        if (!customer) throw missing("Customer");
        const [[recipient]] = await connection.execute(
          `SELECT CAST(id AS CHAR) AS id FROM dmt_saved_recipient_numbers
          WHERE payer_id=? AND ${byNumber ? "number_fingerprint" : "id"}=?`,
          [userId, key],
        );
        let recipientId = recipient?.id;
        if (!recipientId) {
          if (!byNumber) throw missing("Saved recipient");
          await connection.execute(
            "INSERT INTO dmt_saved_recipient_numbers (payer_id, number_fingerprint) VALUES (?, ?)",
            [userId, key],
          );
          const [[created]] = await connection.execute(
            "SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id",
          );
          recipientId = created.id;
        }
        const maskedAccount = `ending in ${accountNumber.slice(-4)}`;
        let identity;
        try {
          identity = fingerprintSavedBankIdentity(
            userId,
            recipientId,
            ifscCode,
            accountNumber,
          );
        } catch {
          throw unavailable("Bank destination storage is unavailable");
        }
        // The payer row lock serializes both the historical lookup and the first claim.
        const [[claimed]] = await connection.execute(
          `SELECT ${bankSummary}
          FROM dmt_saved_bank_identities i JOIN payout_beneficiaries b ON b.id=i.beneficiary_id
          WHERE i.identity_fingerprint=? AND i.payer_id=? AND i.recipient_id=?`,
          [identity, userId, recipientId],
        );
        if (claimed) return savedBank(claimed);
        let destination = await findHistoricalBank(
          connection,
          userId,
          recipientId,
          ifscCode,
          accountNumber,
          maskedAccount,
        );
        if (!destination) {
          let reference, ciphertext;
          try {
            reference = fingerprintPayoutBankDestination(
              userId,
              recipientId,
              ifscCode,
              accountNumber,
              catalogueBank,
            );
            ciphertext = encryptAccountNumber(accountNumber);
          } catch {
            throw unavailable("Bank destination storage is unavailable");
          }
          await connection.execute(
            `INSERT INTO payout_beneficiaries
            (user_id, gateway, provider_beneficiary_reference, recipient_id, masked_account_reference, bank_ifsc_code, bank_account_ciphertext,
              bank_catalogue_id, bank_catalogue_name, display_name)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              userId,
              LOCAL_BANK_DESTINATION,
              reference,
              recipientId,
              maskedAccount,
              ifscCode,
              ciphertext,
              catalogueBank?.id ?? null,
              catalogueBank?.name ?? null,
              catalogueBank?.holder ?? null,
            ],
          );
          [[destination]] = await connection.execute(
            `SELECT ${bankSummary} FROM payout_beneficiaries b WHERE b.id=LAST_INSERT_ID()`,
          );
          if (!destination)
            throw unavailable("Bank destination could not be saved");
        }
        const bank = savedBank(destination);
        await connection.execute(
          `INSERT INTO dmt_saved_bank_identities
          (identity_fingerprint, payer_id, recipient_id, beneficiary_id) VALUES (?, ?, ?, ?)`,
          [identity, userId, recipientId, bank.id],
        );
        return bank;
      });
    },

    async issueAccountVerificationQuote({ userId, beneficiaryId }) {
      payoutId(userId);
      payoutId(beneficiaryId);
      if (
        !Number.isSafeInteger(quoteTtlSeconds) ||
        quoteTtlSeconds < 1 ||
        quoteTtlSeconds > 2147483647
      ) {
        throw new ApiError(
          503,
          "Account verification quote expiry is not configured",
          [],
          "ACCOUNT_VERIFICATION_QUOTE_UNAVAILABLE",
        );
      }
      return transaction(async (connection) => {
        const terms = await currentTerms(connection, userId, beneficiaryId, {
          lockDestination: true,
        });
        const { schemeId, versionId, currency, chargePaise } = terms.pricing;
        const quoteFields = {
          beneficiaryId,
          recipientId: terms.recipientId,
          feePayerId: userId,
          schemeId,
          schemeVersionId: versionId,
          currency,
          verificationChargePaise: chargePaise,
        };
        const [[previous]] = await connection.execute(
          `SELECT id, fingerprint,
          DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt
          FROM dmt_account_verification_quotes WHERE user_id = CAST(? AS UNSIGNED) AND beneficiary_id = CAST(? AS UNSIGNED)
          AND destination_fingerprint = ? AND expires_at > UTC_TIMESTAMP(3) ORDER BY created_at DESC, id DESC LIMIT 1`,
          [userId, beneficiaryId, terms.destinationFingerprint],
        );
        if (
          previous &&
          previous.fingerprint === quoteFingerprint(previous.id, terms)
        ) {
          return { ...previous, ...quoteFields };
        }
        const id = randomUUID();
        const fingerprint = quoteFingerprint(id, terms);
        await connection.execute(
          `INSERT INTO dmt_account_verification_quotes
          (id, user_id, beneficiary_id, recipient_id, fee_payer_id, destination_fingerprint, scheme_id, scheme_version_id, snapshot, fingerprint, created_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP(3)))`,
          [
            id,
            userId,
            beneficiaryId,
            terms.recipientId,
            userId,
            terms.destinationFingerprint,
            schemeId,
            versionId,
            JSON.stringify(terms),
            fingerprint,
            quoteTtlSeconds,
          ],
        );
        const [[{ expiresAt }]] = await connection.execute(
          `SELECT DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt
          FROM dmt_account_verification_quotes WHERE id = ?`,
          [id],
        );
        return { id, fingerprint, expiresAt, ...quoteFields };
      });
    },

    async confirmAccountVerificationQuote(
      { userId, quoteId, fingerprint, idempotencyKey },
      { recordOnly = false } = {},
    ) {
      payoutId(userId);
      quoteCredentials(quoteId, fingerprint);
      validateIdempotencyKey(idempotencyKey);
      return transaction(async (connection) => {
        await requireFinancialKyc(connection, userId);
        // The quote lock serializes confirmation without taking any wallet lock.
        const [[quote]] = await connection.execute(
          `SELECT CAST(beneficiary_id AS CHAR) AS beneficiaryId,
          fingerprint, expires_at <= UTC_TIMESTAMP(3) AS expired FROM dmt_account_verification_quotes
          WHERE id = ? AND user_id = CAST(? AS UNSIGNED) FOR UPDATE`,
          [quoteId, userId],
        );
        if (!quote) throw missing("Account verification quote");
        if (quote.fingerprint !== fingerprint) throw changed();
        const [[prior]] = await connection.execute(
          `SELECT ${attemptFields} FROM dmt_account_verification_attempts
          WHERE user_id=? AND quote_id=? AND idempotency_key=?`,
          [userId, quoteId, idempotencyKey],
        );
        const priorStatus =
          prior && (await getWorkflowStatus(prior.attemptId, connection));
        if (priorStatus)
          return attemptStatus({ ...prior, status: priorStatus }, true);
        if (Number(quote.expired)) throw expired();

        const terms = await revalidate(connection, {
          userId,
          beneficiaryId: quote.beneficiaryId,
          quoteId,
          fingerprint,
        });

        const [attempts] = await connection.execute(
          `SELECT ${attemptFields}, idempotency_key FROM dmt_account_verification_attempts
          WHERE user_id = CAST(? AS UNSIGNED) AND
          ((beneficiary_id = CAST(? AS UNSIGNED) AND destination_fingerprint = ?) OR idempotency_key = ?)`,
          [
            userId,
            quote.beneficiaryId,
            terms.destinationFingerprint,
            idempotencyKey,
          ],
        );
        const usedKey = attempts.find(
          (row) => row.idempotency_key === idempotencyKey,
        );
        if (usedKey && usedKey.quoteId !== quoteId) throw keyReused();
        if (usedKey)
          return attemptStatus(
            {
              ...usedKey,
              status: recordOnly
                ? usedKey.status
                : await queue(connection, usedKey, terms),
            },
            true,
          );
        if (attempts.length)
          throw conflict(
            "Account verification quote already confirmed",
            "ACCOUNT_VERIFICATION_QUOTE_USED",
          );

        // The durable record expresses a blocked request, with no dispatch or charge.
        try {
          const [result] = await connection.execute(
            `INSERT INTO dmt_account_verification_attempts
            (quote_id, user_id, beneficiary_id, destination_fingerprint, idempotency_key)
            SELECT id, user_id, beneficiary_id, destination_fingerprint, ? FROM dmt_account_verification_quotes
            WHERE id = ? AND user_id = CAST(? AS UNSIGNED) AND expires_at > UTC_TIMESTAMP(3)`,
            [idempotencyKey, quoteId, userId],
          );
          if (result.affectedRows !== 1) throw expired();
        } catch (error) {
          if (error.code === "ER_DUP_ENTRY") throw keyReused();
          throw error;
        }
        const [[attempt]] = await connection.execute(
          `SELECT ${attemptFields} FROM dmt_account_verification_attempts
          WHERE quote_id = ? AND user_id = CAST(? AS UNSIGNED)`,
          [quoteId, userId],
        );
        if (!attempt)
          throw unavailable(
            "Account verification attempt could not be confirmed",
          );
        return attemptStatus(
          {
            ...attempt,
            status: recordOnly
              ? attempt.status
              : await queue(connection, attempt, terms),
          },
          false,
        );
      });
    },

    async findAccountVerificationAttempt({ userId, attemptId }) {
      const [[attempt]] = await db.execute(
        `SELECT ${attemptFields} FROM dmt_account_verification_attempts
        WHERE id = CAST(? AS UNSIGNED) AND user_id = CAST(? AS UNSIGNED)`,
        [payoutId(attemptId), payoutId(userId)],
      );
      if (!attempt) throw missing("Account verification attempt");
      return attemptStatus({
        ...attempt,
        status: (await getWorkflowStatus(attemptId)) ?? attempt.status,
      });
    },
  };
}
