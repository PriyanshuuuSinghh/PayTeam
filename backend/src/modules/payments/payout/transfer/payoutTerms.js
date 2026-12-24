import ApiError from "../../../../utils/ApiError.js";
import { requireFinancialKyc } from "../../../kyc/financialEligibility.js";
import { resolveCustomerScheme } from "../../../scheme-management/schemeResolution.js";
import { findPublishedPricing } from "../../../scheme-management/pricingQuote.model.js";
import { DMT } from "../../../scheme-management/transferPricing.js";
import { resolvePublishedTransferPricing } from "../../../scheme-management/transferPricing.service.js";
import { conflict, invalid } from "../../payment.errors.js";
import { hashIdempotencyPayload } from "../../paymentIdempotency.js";
import { currentRecipientEvidence } from "../recipients/recipientAccess.js";

const MAX_PAISE = 999999999999999999n;
const statuses = ["PENDING", "UNKNOWN", "SUCCESS", "FAILED", "CANCELLED"];
const quotePattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const blocked = () =>
  new ApiError(
    503,
    "Approved payout policy and pricing are unavailable",
    [],
    "PAYOUT_POLICY_BLOCKED",
  );
const denied = () =>
  new ApiError(
    403,
    "Customer or beneficiary is not eligible for payout",
    [],
    "PAYOUT_INELIGIBLE",
  );

function payoutId(value) {
  if (
    typeof value !== "string" ||
    value !== value.trim() ||
    !/^[1-9]\d{0,19}$/.test(value) ||
    BigInt(value) > 18446744073709551615n
  )
    throw invalid("Invalid payout identifier");
  return value;
}

function payoutPaise(value) {
  if (
    typeof value !== "string" ||
    value !== value.trim() ||
    !/^(0|[1-9]\d{0,17})$/.test(value)
  )
    throw invalid("Invalid payout amount in paise");
  return BigInt(value);
}

function dmtNetAmount(enteredAmount, charges, minimumTransfer = 0n) {
  if (charges >= enteredAmount)
    throw conflict(
      "Amount must exceed payout charges",
      "PAYOUT_AMOUNT_BELOW_CHARGES",
    );
  const transferAmount = enteredAmount - charges;
  if (transferAmount < minimumTransfer) {
    throw new ApiError(
      409,
      "Bank transfer is below the configured provider minimum",
      [
        {
          transferAmountPaise: transferAmount.toString(),
          minimumTransferPaise: minimumTransfer.toString(),
          minimumEnteredPaise: (minimumTransfer + charges).toString(),
        },
      ],
      "DMT_TRANSFER_BELOW_MINIMUM",
    );
  }
  return transferAmount;
}

function quoteCredentials(id, fingerprint) {
  if (
    typeof id !== "string" ||
    id.length !== 36 ||
    !quotePattern.test(id) ||
    typeof fingerprint !== "string" ||
    fingerprint.length !== 64 ||
    !digestPattern.test(fingerprint)
  ) {
    throw invalid("Invalid payout quote confirmation");
  }
}

function safeBeneficiary(row) {
  if (!row) return null;
  const name =
    typeof row.display_name === "string" &&
    row.display_name === row.display_name.trim() &&
    /^[\p{L}\p{M} .'-]{1,120}$/u.test(row.display_name)
      ? row.display_name
      : null;
  const ending =
    typeof row.masked_account_reference === "string" &&
    /^(?:ending in |[•*]{2,16})(\d{4})$/.exec(row.masked_account_reference);
  return {
    id: String(row.id),
    display_name: name,
    masked_account_reference: ending ? `ending in ${ending[1]}` : null,
    verification_status: row.verification_status,
    status: row.status,
  };
}

function payoutQuoteFingerprint(id, snapshot) {
  const { beneficiaryFingerprint, kycFingerprint, ...terms } = snapshot;
  return hashIdempotencyPayload({ id, terms });
}

function size(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

function approvedPolicy(policy) {
  if (
    !policy ||
    typeof policy.revision !== "string" ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(policy.revision) ||
    !["Payout", "UPIPAYOUT", DMT].includes(policy.serviceCode) ||
    !size(policy.quoteTtlSeconds) ||
    typeof policy.assessEligibility !== "function" ||
    typeof policy.calculateFees !== "function" ||
    !Array.isArray(policy.windows) ||
    (!policy.windows.length && policy.serviceCode !== DMT)
  )
    throw blocked();
  try {
    if (policy.serviceCode !== DMT || policy.serviceId !== DMT)
      payoutId(policy.serviceId);
    if (policy.serviceCode === DMT) {
      if (typeof policy.instant !== "boolean") throw blocked();
    } else payoutId(policy.operatorId);
    const min = payoutPaise(policy.minPrincipalPaise);
    const max = payoutPaise(policy.maxPrincipalPaise);
    if (min === 0n || max < min) throw blocked();
    for (const window of policy.windows) {
      if (
        !size(window.seconds) ||
        !size(window.maxCount) ||
        payoutPaise(window.maxPrincipalPaise) === 0n ||
        !Array.isArray(window.statuses) ||
        !window.statuses.every((status) => statuses.includes(status)) ||
        !["PENDING", "UNKNOWN", "SUCCESS"].every((status) =>
          window.statuses.includes(status),
        )
      )
        throw blocked();
    }
  } catch {
    throw blocked();
  }
}

async function publishedPayoutPricing(connection, schemeId, policy, principal) {
  if (policy.serviceCode === DMT) {
    const amount = `${principal / 100n}.${String(principal % 100n).padStart(2, "0")}`;
    try {
      const price = await resolvePublishedTransferPricing(
        connection,
        schemeId,
        { service: DMT, principal: amount, instant: policy.instant },
        { lock: true },
      );
      if (policy.serviceId !== DMT && price.serviceId !== policy.serviceId)
        throw blocked();
      return price;
    } catch (error) {
      if (error.code === "DMT_SLAB_UNAVAILABLE") throw error;
      if (error instanceof ApiError) throw blocked();
      throw error;
    }
  }
  const pricing = await findPublishedPricing(
    connection,
    schemeId,
    policy.serviceId,
    policy.operatorId,
    { lock: true },
  );
  if (
    pricing?.serviceCode !== policy.serviceCode ||
    Number(pricing.approved) !== 1 ||
    Number(pricing.configured) !== 1 ||
    pricing.charge == null
  )
    throw blocked();
  return pricing;
}

// Both quote issuance and confirmation read current underwriting and pricing
// under shared DB locks. Policy functions are synchronous, local and server-owned.
async function currentPayoutTerms(
  connection,
  { userId, beneficiaryId, principalPaise },
  policy,
  lockedPreparation = null,
) {
  // Only the confirmation repository passes a context it just loaded under
  // this transaction's locks. Direct quote paths still independently read.
  if (
    lockedPreparation &&
    (lockedPreparation.connection !== connection ||
      lockedPreparation.snapshot.userId !== userId ||
      lockedPreparation.snapshot.beneficiaryId !== beneficiaryId ||
      lockedPreparation.snapshot.enteredAmountPaise !== principalPaise)
  )
    throw blocked();
  const customer =
    lockedPreparation?.customer ??
    (await requireFinancialKyc(connection, userId));
  const beneficiary =
    lockedPreparation?.beneficiary ??
    (
      await connection.execute(
        `SELECT CAST(b.id AS CHAR) AS id, b.status, b.gateway, b.provider_beneficiary_reference,
    b.display_name, b.masked_account_reference, b.verification_status, b.created_at,
    CAST(b.recipient_id AS CHAR) AS recipientId FROM payout_beneficiaries b
    WHERE b.id = CAST(? AS UNSIGNED) AND b.user_id = CAST(? AS UNSIGNED) FOR SHARE`,
        [beneficiaryId, userId],
      )
    )[0][0];
  if (!beneficiary)
    throw new ApiError(404, "Beneficiary not found", [], "NOT_FOUND");
  if (
    beneficiary.status !== "ACTIVE" ||
    beneficiary.verification_status !== "VERIFIED"
  )
    throw denied();
  const { recipientId, ...beneficiaryRecord } = beneficiary;
  let evidenceId;
  if (recipientId) {
    evidenceId =
      lockedPreparation?.evidenceId ??
      (await currentRecipientEvidence(connection, userId, beneficiary, {
        lock: true,
      }));
    if (!evidenceId) throw denied();
  }
  approvedPolicy(policy);
  let eligible;
  try {
    eligible = policy.assessEligibility({ customer, beneficiary });
  } catch {
    throw blocked();
  }
  if (eligible !== true) throw denied();
  const enteredAmount = payoutPaise(principalPaise);
  if (
    enteredAmount < payoutPaise(policy.minPrincipalPaise) ||
    enteredAmount > payoutPaise(policy.maxPrincipalPaise)
  ) {
    throw conflict(
      "Payout amount exceeds approved transaction limits",
      "PAYOUT_LIMIT_EXCEEDED",
    );
  }
  const effectiveScheme =
    lockedPreparation?.effectiveScheme ??
    (
      await resolveCustomerScheme(userId, connection, {
        activeOnly: true,
        lock: true,
      })
    ).effectiveScheme;
  // Preview always uses instant DMT pricing. Preserve the generic pricing
  // path for any nonmatching policy rather than reusing incompatible terms.
  const reusePricing =
    lockedPreparation && policy.serviceCode === DMT && policy.instant === true;
  const pricing = reusePricing
    ? lockedPreparation.price
    : await publishedPayoutPricing(
        connection,
        effectiveScheme.id,
        policy,
        enteredAmount,
      );
  if (
    reusePricing &&
    policy.serviceId !== DMT &&
    pricing.serviceId !== policy.serviceId
  )
    throw blocked();
  let fees;
  let total;
  let transferAmount;
  try {
    fees = policy.calculateFees({ principalPaise, pricing });
    const fee = payoutPaise(fees?.feePaise);
    const tax = payoutPaise(fees?.taxPaise);
    const discount = payoutPaise(fees?.discountPaise);
    if (discount > fee + tax) throw blocked();
    const charges = fee + tax - discount;
    if (policy.serviceCode === DMT) {
      // The entered amount is the complete debit; published charges come out of it.
      transferAmount = dmtNetAmount(
        enteredAmount,
        charges,
        payoutPaise(policy.minTransferPaise ?? "0"),
      );
      total = enteredAmount;
    } else {
      transferAmount = enteredAmount;
      total = enteredAmount + charges;
    }
    if (total > MAX_PAISE) throw blocked();
  } catch (error) {
    if (
      ["PAYOUT_AMOUNT_BELOW_CHARGES", "DMT_TRANSFER_BELOW_MINIMUM"].includes(
        error?.code,
      )
    )
      throw error;
    throw blocked();
  }
  return {
    userId,
    beneficiaryId,
    ...(recipientId ? { recipientId, verificationEvidenceId: evidenceId } : {}),
    beneficiaryFingerprint: hashIdempotencyPayload({
      ...beneficiaryRecord,
      created_at: String(beneficiary.created_at),
    }),
    kycFingerprint: hashIdempotencyPayload({
      id: customer.kycId,
      reviewedAt: String(customer.kycReviewedAt),
    }),
    schemeId: effectiveScheme.id,
    schemeVersionId: pricing.versionId,
    serviceId: policy.serviceId,
    operatorId: pricing.operatorId ?? policy.operatorId,
    ...(policy.serviceCode === DMT ? { pricing } : {}),
    policyRevision: policy.revision,
    ...(policy.mode ? { transferMode: policy.mode } : {}),
    currency: "INR",
    ...(policy.serviceCode === DMT
      ? { enteredAmountPaise: enteredAmount.toString() }
      : {}),
    principalPaise: transferAmount.toString(),
    feePaise: fees.feePaise,
    taxPaise: fees.taxPaise,
    discountPaise: fees.discountPaise,
    totalDebitPaise: total.toString(),
  };
}

async function checkPayoutVelocity(connection, userId, principal, policy) {
  // Caller holds the same owner's MAIN wallet lock as every payout writer.
  for (const window of policy.windows) {
    const [[used]] = await connection.execute(
      `SELECT CAST(COUNT(*) AS CHAR) AS attempts,
      CAST(COALESCE(SUM(${policy.serviceCode === DMT ? "COALESCE(total_debit_paise, amount_paise)" : "amount_paise"}), 0) AS CHAR) AS principal FROM payouts
      WHERE user_id = CAST(? AS UNSIGNED) AND created_at > TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3))
      AND status IN (${window.statuses.map(() => "?").join(", ")})`,
      [userId, -window.seconds, ...window.statuses],
    );
    if (
      BigInt(used.attempts) >= BigInt(window.maxCount) ||
      BigInt(used.principal) + principal > payoutPaise(window.maxPrincipalPaise)
    ) {
      throw conflict("Payout velocity limit exceeded", "PAYOUT_LIMIT_EXCEEDED");
    }
  }
}

export {
  payoutId,
  payoutPaise,
  dmtNetAmount,
  quoteCredentials,
  payoutQuoteFingerprint,
  safeBeneficiary,
  currentPayoutTerms,
  checkPayoutVelocity,
};
