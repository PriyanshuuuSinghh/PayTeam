import ApiError from "../../../../utils/ApiError.js";
import { parsePaise } from "../../money.js";
import { invalid, unavailable } from "../../payment.errors.js";
import {
  assertIdempotencyPayloadMatches,
  createIdempotencyScope,
  hashIdempotencyPayload,
  validateIdempotencyKey,
} from "../../paymentIdempotency.js";
import { payoutId, quoteCredentials, safeBeneficiary } from "./payoutTerms.js";

const PAYOUT_OPERATION = "PAYOUT";
const PAYOUT_STATES = Object.freeze([
  "PENDING",
  "SUCCESS",
  "FAILED",
  "UNKNOWN",
  "CANCELLED",
]);

function createPayoutService({ repository }) {
  async function listBeneficiaries(userId) {
    requireUser(userId);
    return (await repository.listBeneficiaries({ userId })).map(
      safeBeneficiary,
    );
  }

  async function listRecipientBankChoices({ userId, recipientNumber }) {
    requireUser(userId);
    return repository.listRecipientBankChoices({ userId, recipientNumber });
  }

  async function createBeneficiary({ userId, details }) {
    requireUser(userId);
    requireFields(details, ["recipientNumber", "accountNumber", "ifscCode"]);
    const { recipientNumber, accountNumber, ifscCode } = details;
    return repository.addBankDestination({
      userId,
      recipientNumber,
      details: { accountNumber, ifscCode },
    });
  }

  async function verifyBeneficiary({ userId, beneficiaryId }) {
    requireUser(userId);
    const beneficiary = await repository.findBeneficiaryForUser({
      userId,
      beneficiaryId: payoutId(beneficiaryId),
    });
    if (!beneficiary)
      throw new ApiError(404, "Beneficiary not found", [], "NOT_FOUND");
    throw payoutDisabled();
  }

  async function quoteAccountVerification(input) {
    requireUser(input?.userId);
    requireFields(input, ["userId", "beneficiaryId"]);
    return repository.issueAccountVerificationQuote(input);
  }

  async function confirmAccountVerification(input) {
    requireUser(input?.userId);
    requireFields(input, [
      "userId",
      "quoteId",
      "fingerprint",
      "idempotencyKey",
    ]);
    return repository.confirmAccountVerificationQuote(input);
  }

  async function getAccountVerificationAttempt(input) {
    requireUser(input?.userId);
    requireFields(input, ["userId", "attemptId"]);
    return repository.findAccountVerificationAttempt(input);
  }

  async function createPayout({
    userId,
    beneficiaryId,
    amount,
    idempotencyKey,
  }) {
    requireUser(userId);
    validateIdempotencyKey(idempotencyKey);
    const amountPaise = parsePaise(amount);
    const beneficiaryReference = payoutId(beneficiaryId);
    const payloadHash = hashIdempotencyPayload({
      operation: PAYOUT_OPERATION,
      beneficiaryId: beneficiaryReference,
      amountPaise: amountPaise.toString(),
    });
    const scope = createIdempotencyScope(
      userId,
      PAYOUT_OPERATION,
      idempotencyKey,
    );
    const existing = await repository.findIdempotentPayout(scope);
    if (existing) return replay(existing, payloadHash);

    throw payoutDisabled();
  }

  async function quotePayout(input) {
    requireUser(input?.userId);
    requireFields(input, ["userId", "beneficiaryId", "amount"]);
    return repository.issuePayoutQuote({
      userId: input.userId,
      beneficiaryId: payoutId(input.beneficiaryId),
      principalPaise: parsePaise(input.amount).toString(),
    });
  }

  async function confirmPayout(input) {
    requireUser(input?.userId);
    requireFields(input, [
      "userId",
      "quoteId",
      "fingerprint",
      "idempotencyKey",
    ]);
    quoteCredentials(input.quoteId, input.fingerprint);
    validateIdempotencyKey(input.idempotencyKey);
    const result = await repository.confirmPayoutQuote(input);
    return safePayout(result.transaction, !result.created);
  }

  async function getPayout({ userId, payoutId: id }) {
    requireUser(userId);
    const payout = await repository.findPayoutForUser({
      userId,
      payoutId: payoutId(id),
    });
    if (!payout) throw new ApiError(404, "Payout not found", [], "NOT_FOUND");
    return safePayout(payout);
  }

  return Object.freeze({
    listBeneficiaries,
    listRecipientBankChoices,
    createBeneficiary,
    verifyBeneficiary,
    quoteAccountVerification,
    confirmAccountVerification,
    getAccountVerificationAttempt,
    createPayout,
    quotePayout,
    confirmPayout,
    getPayout,
  });
}

// Keep payout writes disabled until eligibility, quotes and the provider
// contract can be enforced. This process has no payout dispatch worker.
function payoutDisabled() {
  return new ApiError(503, "Payouts are disabled", [], "NOT_CONFIGURED");
}

function replay(transaction, expectedHash) {
  assertIdempotencyPayloadMatches(transaction, expectedHash);
  return safePayout(transaction, true);
}

function safePayout(transaction, replayed = false) {
  if (!transaction || !PAYOUT_STATES.includes(transaction.status))
    throw unavailable("Payout record is incomplete or invalid");
  return {
    payoutId: transaction.id,
    request_id: transaction.request_id,
    amount: formatRupees(transaction.amount_paise),
    ...(transaction.total_debit_paise == null
      ? {}
      : { totalDebit: formatRupees(transaction.total_debit_paise) }),
    currency: transaction.currency,
    status: transaction.status,
    reconciliation_required: Boolean(
      transaction.reconciliation_required || transaction.status === "UNKNOWN",
    ),
    ...(transaction.provider_reference
      ? { providerReference: transaction.provider_reference }
      : {}),
    ...(transaction.provider_utr ? { utr: transaction.provider_utr } : {}),
    replayed,
  };
}

function formatRupees(value) {
  if (!/^\d+$/.test(String(value)))
    throw unavailable("Payout amount record is invalid");
  const paise = BigInt(value);
  return `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
}

function requireFields(value, fields) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(value, field))
  )
    throw invalid("Unexpected payout input fields");
}

function requireUser(userId) {
  if (!userId)
    throw new ApiError(401, "Authentication required", [], "UNAUTHORIZED");
  payoutId(userId);
}

export { PAYOUT_OPERATION, PAYOUT_STATES, createPayoutService };
