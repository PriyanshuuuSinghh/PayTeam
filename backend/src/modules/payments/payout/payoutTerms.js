import ApiError from "../../../utils/ApiError.js";
import { resolveCustomerScheme } from "../../scheme-management/schemeResolution.js";
import { findPublishedPricing } from "../../scheme-management/pricingQuote.model.js";
import { DMT } from "../../scheme-management/transferPricing.js";
import { resolvePublishedTransferPricing } from "../../scheme-management/transferPricing.service.js";
import { conflict, invalid } from "../payment.errors.js";
import { hashIdempotencyPayload } from "../paymentIdempotency.js";
import { currentRecipientEvidence } from "./recipientAccess.js";

const MAX_PAISE = 999999999999999999n;
const statuses = ["PENDING", "UNKNOWN", "SUCCESS", "FAILED", "CANCELLED"];
const quotePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const blocked = () => new ApiError(503, "Approved payout policy and pricing are unavailable", [], "PAYOUT_POLICY_BLOCKED");
const denied = () => new ApiError(403, "Customer or beneficiary is not eligible for payout", [], "PAYOUT_INELIGIBLE");

function payoutId(value) {
  if (typeof value !== "string" || value !== value.trim() || !/^[1-9]\d{0,19}$/.test(value) || BigInt(value) > 18446744073709551615n) throw invalid("Invalid payout identifier");
  return value;
}

function payoutPaise(value) {
  if (typeof value !== "string" || value !== value.trim() || !/^(0|[1-9]\d{0,17})$/.test(value)) throw invalid("Invalid payout amount in paise");
  return BigInt(value);
}

function quoteCredentials(id, fingerprint) {
  if (typeof id !== "string" || id.length !== 36 || !quotePattern.test(id) || typeof fingerprint !== "string" || fingerprint.length !== 64 || !digestPattern.test(fingerprint)) {
    throw invalid("Invalid payout quote confirmation");
  }
}

function safeBeneficiary(row) {
  if (!row) return null;
  const name = typeof row.display_name === "string" && row.display_name === row.display_name.trim() && /^[\p{L}\p{M} .'-]{1,120}$/u.test(row.display_name) ? row.display_name : null;
  const ending = typeof row.masked_account_reference === "string" && /^(?:ending in |[•*]{2,16})(\d{4})$/.exec(row.masked_account_reference);
  return { id: String(row.id), display_name: name, masked_account_reference: ending ? `ending in ${ending[1]}` : null,
    verification_status: row.verification_status, status: row.status };
}

function payoutQuoteFingerprint(id, snapshot) {
  const { beneficiaryFingerprint, kycFingerprint, ...terms } = snapshot;
  return hashIdempotencyPayload({ id, terms });
}

function size(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

function approvedPolicy(policy) {
  if (!policy || typeof policy.revision !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(policy.revision) ||
      !["Payout", "UPIPAYOUT", DMT].includes(policy.serviceCode) || !size(policy.quoteTtlSeconds) ||
      typeof policy.assessEligibility !== "function" || typeof policy.calculateFees !== "function" ||
      !Array.isArray(policy.windows) || !policy.windows.length) throw blocked();
  try {
    payoutId(policy.serviceId);
    if (policy.serviceCode === DMT) {
      if (typeof policy.instant !== "boolean") throw blocked();
    } else payoutId(policy.operatorId);
    const min = payoutPaise(policy.minPrincipalPaise);
    const max = payoutPaise(policy.maxPrincipalPaise);
    if (min === 0n || max < min) throw blocked();
    for (const window of policy.windows) {
      if (!size(window.seconds) || !size(window.maxCount) || payoutPaise(window.maxPrincipalPaise) === 0n ||
          !Array.isArray(window.statuses) || !window.statuses.every(status => statuses.includes(status)) ||
          !["PENDING", "UNKNOWN", "SUCCESS"].every(status => window.statuses.includes(status))) throw blocked();
    }
  } catch { throw blocked(); }
}

async function publishedPayoutPricing(connection, schemeId, policy, principal) {
  if (policy.serviceCode === DMT) {
    const amount = `${principal / 100n}.${String(principal % 100n).padStart(2, "0")}`;
    try {
      const price = await resolvePublishedTransferPricing(connection, schemeId,
        { service: DMT, principal: amount, instant: policy.instant }, { lock: true });
      if (price.serviceId !== policy.serviceId) throw blocked();
      return price;
    } catch (error) {
      if (error.code === "DMT_SLAB_UNAVAILABLE") throw error;
      if (error instanceof ApiError) throw blocked();
      throw error;
    }
  }
  const pricing = await findPublishedPricing(connection, schemeId, policy.serviceId, policy.operatorId, { lock: true });
  if (pricing?.serviceCode !== policy.serviceCode || Number(pricing.approved) !== 1 ||
      Number(pricing.configured) !== 1 || pricing.charge == null) throw blocked();
  return pricing;
}

// Both quote issuance and confirmation read current underwriting and pricing
// under shared DB locks. Policy functions are synchronous, local and server-owned.
export async function hasSuccessfulBankPayout(connection, userId, beneficiaryId) {
  const [[success]] = await connection.execute(`SELECT 1 FROM payouts
    WHERE user_id=? AND beneficiary_id=? AND status='SUCCESS' LIMIT 1`, [userId, beneficiaryId]);
  return Boolean(success);
}

export async function firstBankPayoutPricing(connection, { userId, beneficiaryId, catalogueId, schemeId }) {
  const firstPayout = Boolean(catalogueId) && !await hasSuccessfulBankPayout(connection, userId, beneficiaryId);
  if (!firstPayout) return { firstPayout, accountVerificationChargePaise: "0" };
  const price = await resolvePublishedTransferPricing(connection, schemeId, { service: "ACCOUNT_VERIFY" }, { lock: true });
  return { firstPayout, accountVerificationChargePaise: price.chargePaise };
}

async function currentPayoutTerms(connection, { userId, beneficiaryId, principalPaise }, policy) {
  const [[customer]] = await connection.execute(`SELECT u.status, r.slug AS role, k.status AS kycStatus,
    CAST(k.id AS CHAR) AS kycId, k.reviewed_at AS kycReviewedAt
    FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN kyc_cases k ON k.user_id = u.id
    WHERE u.id = CAST(? AS UNSIGNED) FOR SHARE`, [userId]);
  if (customer?.status !== "active" || customer.role !== "US" || customer.kycStatus !== "approved") throw denied();
  const [[beneficiary]] = await connection.execute(`SELECT CAST(b.id AS CHAR) AS id, b.status, b.gateway, b.provider_beneficiary_reference,
    b.display_name, b.masked_account_reference, b.verification_status, b.created_at, b.bank_catalogue_id AS catalogueId,
    CAST(b.recipient_id AS CHAR) AS recipientId FROM payout_beneficiaries b
    WHERE b.id = CAST(? AS UNSIGNED) AND b.user_id = CAST(? AS UNSIGNED) FOR SHARE`, [beneficiaryId, userId]);
  if (!beneficiary) throw new ApiError(404, "Beneficiary not found", [], "NOT_FOUND");
  if (beneficiary.status !== "ACTIVE" || beneficiary.verification_status !== "VERIFIED") throw denied();
  const { recipientId, catalogueId, ...beneficiaryRecord } = beneficiary;
  let evidenceId;
  if (recipientId) {
    evidenceId = await currentRecipientEvidence(connection, userId, beneficiary, { lock: true });
    if (!evidenceId) throw denied();
  }
  approvedPolicy(policy);
  let eligible;
  try { eligible = policy.assessEligibility({ customer, beneficiary }); }
  catch { throw blocked(); }
  if (eligible !== true) throw denied();
  const principal = payoutPaise(principalPaise);
  if (principal < payoutPaise(policy.minPrincipalPaise) || principal > payoutPaise(policy.maxPrincipalPaise)) {
    throw conflict("Payout principal exceeds approved transaction limits", "PAYOUT_LIMIT_EXCEEDED");
  }
  const { effectiveScheme } = await resolveCustomerScheme(userId, connection, { activeOnly: true, lock: true });
  const pricing = await publishedPayoutPricing(connection, effectiveScheme.id, policy, principal);
  // The contingent charge is quoted separately. Reservation and collection
  // still require an approved execution and settlement policy.
  const verificationFee = policy.serviceCode === DMT && recipientId && catalogueId
    ? await firstBankPayoutPricing(connection, { userId, beneficiaryId, catalogueId, schemeId: effectiveScheme.id })
    : {};
  let fees;
  let total;
  try {
    fees = policy.calculateFees({ principalPaise, pricing });
    const fee = payoutPaise(fees?.feePaise);
    const tax = payoutPaise(fees?.taxPaise);
    const discount = payoutPaise(fees?.discountPaise);
    // A subsidy of principal would need a separately funded posting. The
    // current reservation secures only what is debited from this wallet.
    if (discount > fee + tax) throw blocked();
    total = principal + fee + tax - discount;
    if (total > MAX_PAISE) throw blocked();
  } catch { throw blocked(); }
  return {
    userId, beneficiaryId, ...(recipientId ? { recipientId, verificationEvidenceId: evidenceId } : {}),
    beneficiaryFingerprint: hashIdempotencyPayload({ ...beneficiaryRecord, created_at: String(beneficiary.created_at) }),
    kycFingerprint: hashIdempotencyPayload({ id: customer.kycId, reviewedAt: String(customer.kycReviewedAt) }),
    schemeId: effectiveScheme.id, schemeVersionId: pricing.versionId, serviceId: policy.serviceId,
    operatorId: pricing.operatorId ?? policy.operatorId, ...(policy.serviceCode === DMT ? { pricing } : {}), ...verificationFee,
    policyRevision: policy.revision, currency: "INR", principalPaise, feePaise: fees.feePaise, taxPaise: fees.taxPaise,
    discountPaise: fees.discountPaise, totalDebitPaise: total.toString(),
  };
}

async function checkPayoutVelocity(connection, userId, principal, policy) {
  // Caller holds the same owner's MAIN wallet lock as every payout writer.
  for (const window of policy.windows) {
    const [[used]] = await connection.execute(`SELECT CAST(COUNT(*) AS CHAR) AS attempts,
      CAST(COALESCE(SUM(amount_paise), 0) AS CHAR) AS principal FROM payouts
      WHERE user_id = CAST(? AS UNSIGNED) AND created_at > TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3))
      AND status IN (${window.statuses.map(() => "?").join(", ")})`, [userId, -window.seconds, ...window.statuses]);
    if (BigInt(used.attempts) >= BigInt(window.maxCount) || BigInt(used.principal) + principal > payoutPaise(window.maxPrincipalPaise)) {
      throw conflict("Payout velocity limit exceeded", "PAYOUT_LIMIT_EXCEEDED");
    }
  }
}

export { payoutId, payoutPaise, quoteCredentials, payoutQuoteFingerprint, safeBeneficiary, currentPayoutTerms, checkPayoutVelocity };
