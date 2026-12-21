import ApiError from "../../utils/ApiError.js";
import pool from "../../config/db.js";
import asyncHandler from "../../utils/asyncHandler.js";
import {
  DEVELOPMENT_AGREEMENT_CODE, CUSTOMER_AGREEMENT_CODE, getLiveKycConfig,
  getApprovedEvidence, matchesAadhaarSession, validVersion,
} from "./liveKycConfig.js";
import { DEVELOPMENT_ONLY_PROVIDER_NAMES } from "./document-verification/digilocker/digilocker.model.js";
import { PRODUCTION_PAN_PROVIDER, REVIEWED_PAN_PROVIDER } from "./document-verification/pan/pan.model.js";

// Submission and approval already hold the case lock. Financial callers must
// independently establish ownership and the reviewed state on their connection.
async function assessEvidence(db, { userId, caseId }, policy) {
  const financial = userId !== undefined;
  const versions = policy.agreementVersions;
  const cutoff = financial ? "k.reviewed_at" : "CURRENT_TIMESTAMP";    
  // DigiLocker stores milliseconds. Compare against the current instant and
  // the last representable second of the approval (reviewed_at is DATETIME).
  // Keep every evidence read inside the locking query. A non-locking subquery
  // can establish a stale snapshot before concurrent quote confirmations serialize.
  const [rows] = await db.execute(
    
    `SELECT v.verification_type AS kind, CAST(u.id AS CHAR) AS ownerId, v.provider, CAST(i.verification_id AS CHAR) AS identityId,
            v.verified_at <= ${cutoff} AS timely, b.case_id IS NOT NULL AS bankVerified,
            a.agreement_version AS agreementVersion, dev.case_id IS NOT NULL AS testAgreement,
            u.status, r.slug AS role, k.status AS kycStatus,
            CAST(k.id AS CHAR) AS kycId, k.reviewed_at AS kycReviewedAt,
            step.step_number AS stepNumber,
            s.provider AS sessionProvider, d.id IS NOT NULL AS untrusted
     FROM users u JOIN roles r ON r.id=u.role_id
     JOIN kyc_cases k ON k.user_id=u.id AND ${financial ? "u.id" : "k.id"}=CAST(? AS UNSIGNED)
     JOIN kyc_steps step ON step.case_id=k.id AND step.status='completed'
       AND step.completed_at<=${cutoff} AND step.failure_code IS NULL
     ${financial ? `JOIN kyc_status_history decision ON decision.case_id=k.id AND decision.new_status='approved'
       AND decision.old_status IN ('submitted','under_review')
       AND decision.created_at>=k.reviewed_at AND decision.created_at<=CURRENT_TIMESTAMP
     JOIN users reviewer ON reviewer.id=decision.actor_user_id AND reviewer.id<>u.id
     JOIN roles adminRole ON adminRole.id=reviewer.role_id AND adminRole.slug='AD'
     LEFT JOIN kyc_status_history later ON later.case_id=k.id AND later.id>decision.id` : ""}
     LEFT JOIN kyc_verifications v ON v.case_id=k.id AND v.status='verified' AND v.failure_code IS NULL
     LEFT JOIN kyc_digilocker_sessions s ON s.user_id=u.id AND s.case_id=k.id AND s.verification_id=v.id
       AND s.verification_type='aadhaar'
       AND s.status='verified' AND s.failure_code IS NULL AND s.consumed_at <= s.verified_at
       AND s.verified_at <= CURRENT_TIMESTAMP(3)
       ${financial ? "AND s.verified_at < TIMESTAMPADD(SECOND, 1, k.reviewed_at)" : ""}
       AND LENGTH(s.authorization_code_hash)=64 AND LENGTH(s.code_verifier_hash)=64
       AND s.provider_init_status='success' AND s.provider_init_code='1000'
     LEFT JOIN kyc_identity_data i ON i.case_id=k.id AND i.user_id=u.id
       AND i.verification_id=v.id AND i.identity_type=v.verification_type AND LENGTH(i.payload_ciphertext)>0
     LEFT JOIN bank_accounts b ON b.case_id=k.id AND b.verification_status='verified'
       AND b.verified_at <= ${cutoff} AND TRIM(b.provider_reference)<>''
     LEFT JOIN agreement_acceptances a ON a.case_id=k.id
       AND HEX(a.agreement_code)=HEX(?) AND a.accepted_at<=${cutoff}
       ${versions ? `AND HEX(a.agreement_version) IN (${versions.map(() => "HEX(?)").join(",")})` : ""}
     LEFT JOIN agreement_acceptances dev ON dev.case_id=k.id AND dev.agreement_code=?
     LEFT JOIN kyc_verifications d ON d.case_id=k.id
       AND d.provider IN (${DEVELOPMENT_ONLY_PROVIDER_NAMES.map(() => "?").join(",")})
     WHERE u.status='active' AND r.slug='US'
       ${financial ? `AND k.status='approved' AND k.submitted_at<=k.reviewed_at
         AND k.reviewed_at<=CURRENT_TIMESTAMP AND k.rejection_reason IS NULL AND later.id IS NULL` : ""}
     FOR SHARE`,
    [financial ? userId : caseId, CUSTOMER_AGREEMENT_CODE, ...(versions ?? []),
      DEVELOPMENT_AGREEMENT_CODE, ...DEVELOPMENT_ONLY_PROVIDER_NAMES],
  );
  if (!rows.length) return "REVIEW_REQUIRED";
  // Submission itself completes step 7. Review and financial access require all seven.
  const steps = new Set(rows.map(row => Number(row.stepNumber)));
  const required = rows[0].kycStatus === "pending" ? 6 : 7;
  for (let step = 1; step <= required; step++) {
    if (!steps.has(step)) return "REVIEW_REQUIRED";
  }

  // Each document must resolve to one verified, owner-bound identity.
  const identities = new Map();
  for (const row of rows) {
    if (Number(row.untrusted) || !row.identityId || Number(row.timely) !== 1)
      return "REVERIFICATION_REQUIRED";
    if (row.kind === "aadhaar") {
      if (!policy.acceptedAadhaarProviders.includes(row.provider) || !matchesAadhaarSession(row.provider, row.sessionProvider))
        return "REVERIFICATION_REQUIRED";
    } else if (row.kind !== "pan" || ![PRODUCTION_PAN_PROVIDER, REVIEWED_PAN_PROVIDER].includes(row.provider)) {
      return "REVERIFICATION_REQUIRED";
    }
    if (identities.has(row.kind) && identities.get(row.kind) !== row.identityId) return "REVIEW_REQUIRED";
    identities.set(row.kind, row.identityId);
  }
  if (identities.size !== 2) return "REVERIFICATION_REQUIRED";
  if (Number(rows[0].bankVerified) !== 1) return "BANK_VERIFICATION_REQUIRED";
  if (Number(rows[0].testAgreement) || !rows.some(row => validVersion(row.agreementVersion)))
    return "AGREEMENT_REQUIRED";
  const { status, role, kycStatus, kycId, kycReviewedAt } = rows[0];
  const approval = { status, role, kycStatus, kycId, kycReviewedAt };
  if (!financial) {
    const provider = rows.find(row => row.kind === "aadhaar").provider;
    approval.review = ["reviewed-v1", rows[0].ownerId, kycId, provider, versions[0]].join(":");
  }
  return approval;
}

const evidenceMessages = {
  REVIEW_REQUIRED: "Check case ownership and completion of all required KYC steps",
  REVERIFICATION_REQUIRED: "Verified Aadhaar and PAN evidence from approved providers is required",
  BANK_VERIFICATION_REQUIRED: "A verified bank account with a provider reference is required",
  AGREEMENT_REQUIRED: "Valid acceptance of the current PayTeam customer agreement is required",
};

export async function requireReviewEvidence(db, caseId) {
  const config = getLiveKycConfig();
  if (!config?.policy)
    throw new ApiError(503, "Configure reviewed KYC and current customer terms before approval",
      [], "FINANCIAL_KYC_CONFIG_INVALID");
  const evidence = await assessEvidence(db, { caseId }, {
    acceptedAadhaarProviders: config.policy.acceptedAadhaarProviders,
    agreementVersions: [config.agreement.version],
  });
  if (typeof evidence === "string")
    throw new ApiError(409, evidenceMessages[evidence], [{ reason: evidence }], "KYC_EVIDENCE_REQUIRED");
  return evidence.review;
}

async function financialEligibility(db, userId) {
  const validId = typeof userId === "string" && /^[1-9]\d{0,19}$/.test(userId) &&
    BigInt(userId) <= 18446744073709551615n;
  if (!validId) return "REVIEW_REQUIRED";
  const policy = getApprovedEvidence();
  // Only the latest approval made by the reviewed workflow can stand in for
  // the documents. A later status event invalidates it even if the case lags.
  const [rows] = await db.execute(
    `SELECT decision.reason AS review, s.provider AS sessionProvider,
            a.agreement_code AS terms, a.agreement_version AS acceptedVersion, u.status, r.slug AS role, k.status AS kycStatus,
            CAST(k.id AS CHAR) AS kycId, k.reviewed_at AS kycReviewedAt
       FROM users u JOIN roles r ON r.id=u.role_id
       JOIN kyc_cases k ON k.user_id=u.id AND u.id=CAST(? AS UNSIGNED)
       JOIN kyc_status_history decision ON decision.case_id=k.id
         AND decision.new_status='approved' AND decision.old_status IN ('submitted','under_review')
         AND decision.actor_user_id<>u.id AND decision.created_at>=k.reviewed_at
         AND decision.created_at<=CURRENT_TIMESTAMP
       JOIN users reviewer ON reviewer.id=decision.actor_user_id
       JOIN roles adminRole ON adminRole.id=reviewer.role_id AND adminRole.slug='AD'
       LEFT JOIN kyc_status_history later ON later.case_id=k.id AND later.id>decision.id
       LEFT JOIN kyc_digilocker_sessions s ON decision.reason IS NOT NULL
         AND s.case_id=k.id AND s.user_id=u.id AND s.verification_type='aadhaar'
         AND s.status='verified' AND s.failure_code IS NULL
       LEFT JOIN agreement_acceptances a ON decision.reason IS NOT NULL AND a.case_id=k.id
         AND a.agreement_code IN (?,?) AND a.accepted_at<=k.reviewed_at
      WHERE u.status='active' AND r.slug='US'
        AND k.status='approved' AND k.submitted_at<=k.reviewed_at
        AND k.reviewed_at<=CURRENT_TIMESTAMP AND k.rejection_reason IS NULL
        AND later.id IS NULL FOR SHARE`,
    [userId, CUSTOMER_AGREEMENT_CODE, DEVELOPMENT_AGREEMENT_CODE],
  );
  if (!rows.length) return "REVIEW_REQUIRED";
  const { review, sessionProvider, terms, acceptedVersion, ...approval } = rows[0];
  // Never promote historical approvals by status alone. Keep their original
  // evidence and eligibility checks until an audited review replaces them.
  if (!review) return assessEvidence(db, { userId }, policy);
  const [version, ownerId, caseId, provider, agreement, extra] = review.split(":");
  if (version !== "reviewed-v1" || extra !== undefined ||
      ownerId !== userId || caseId !== approval.kycId) return "REVIEW_REQUIRED";
  if (!policy.acceptedAadhaarProviders.includes(provider) || !rows.every(row => matchesAadhaarSession(provider, row.sessionProvider))) return "REVERIFICATION_REQUIRED";
  if (rows.some(row => row.terms === DEVELOPMENT_AGREEMENT_CODE) ||
      !rows.some(row => row.terms === CUSTOMER_AGREEMENT_CODE && row.acceptedVersion === agreement) ||
      !validVersion(agreement) || (policy.agreementVersions && !policy.agreementVersions.includes(agreement)))
    return "AGREEMENT_REQUIRED";
  return approval;
}

function kycRequired(reason) {
  return new ApiError(403, "Verified and approved financial KYC required", [{ reason }], "FINANCIAL_KYC_REQUIRED");
}

export async function requireFinancialKyc(db, userId) {
  const evidence = await financialEligibility(db, userId);
  if (typeof evidence === "string") throw kycRequired(evidence);
  return evidence;
}

// Approved owners missing evidence can only see masked recipient details.
export const checkRecipientDiscovery = asyncHandler(async (req, _res, next) => {
  const evidence = await financialEligibility(pool, req.user.id);
  if (typeof evidence === "string") {
    if (!["REVERIFICATION_REQUIRED", "BANK_VERIFICATION_REQUIRED", "AGREEMENT_REQUIRED"].includes(evidence))
      throw kycRequired(evidence);
    req.financialKycReason = evidence;
  }
  next();
});

export const requireCustomerFinancialKyc = asyncHandler(async (req, _res, next) => {
  await requireFinancialKyc(pool, req.user.id);
  next();
});
