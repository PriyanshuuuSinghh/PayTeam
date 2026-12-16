import { getRuntimeEnvironment } from "../../config/env.js";
import ApiError from "../../utils/ApiError.js";
import pool from "../../config/db.js";
import asyncHandler from "../../utils/asyncHandler.js";
import { DEVELOPMENT_AGREEMENT_CODE, CUSTOMER_AGREEMENT_CODE, getLiveKycConfig } from "./liveKycConfig.js";
import { DEVELOPMENT_ONLY_PROVIDER_NAMES } from "./document-verification/digilocker/digilocker.model.js";
import { PRODUCTION_PAN_PROVIDER } from "./document-verification/pan/pan.model.js";

// Submission and approval already hold the case lock. Financial callers must
// independently establish ownership and the reviewed state on their connection.
async function hasProductionEvidence(db, { userId, caseId }) {
  const financial = userId !== undefined;
  const config = getLiveKycConfig();
  if (!config?.policy) return false;
  const versions = financial ? config.policy.agreementVersions : [config.agreement.version];
  const cutoff = financial ? "k.reviewed_at" : "CURRENT_TIMESTAMP";
  const [rows] = await db.execute(
    `SELECT v.verification_type AS kind, v.provider, CAST(i.verification_id AS CHAR) AS identityId,
            v.verified_at <= ${cutoff} AS timely,
            EXISTS (SELECT 1 FROM kyc_digilocker_sessions s
              WHERE s.user_id=u.id AND s.case_id=k.id AND s.verification_id=v.id
                AND s.verification_type='aadhaar' AND s.provider=v.provider
                AND s.status='verified' AND s.consumed_at IS NOT NULL AND s.verified_at IS NOT NULL
                AND s.authorization_code_hash IS NOT NULL AND s.code_verifier_hash IS NOT NULL
                AND s.provider_init_status='success' AND s.provider_init_code='1000') AS authenticated
     FROM users u JOIN roles r ON r.id=u.role_id
     JOIN kyc_cases k ON k.user_id=u.id
     JOIN kyc_verifications v ON v.case_id=k.id AND v.status='verified'
     LEFT JOIN kyc_identity_data i ON i.case_id=k.id AND i.user_id=u.id
       AND i.verification_id=v.id AND i.identity_type=v.verification_type
     JOIN bank_accounts b ON b.case_id=k.id AND b.verification_status='verified'
       AND b.verified_at <= ${cutoff} AND TRIM(b.provider_reference)<>''
     WHERE ${financial ? "u.id" : "k.id"}=CAST(? AS UNSIGNED) AND u.status='active' AND r.slug='US'
       ${financial ? "AND k.status='approved' AND k.reviewed_at IS NOT NULL" : ""}
       AND EXISTS (SELECT 1 FROM agreement_acceptances a WHERE a.case_id=k.id
         AND HEX(a.agreement_code)=HEX(?) AND a.accepted_at<=${cutoff}
         AND HEX(a.agreement_version) IN (${versions.map(() => "HEX(?)").join(",")}))
       AND NOT EXISTS (SELECT 1 FROM kyc_verifications d WHERE d.case_id=k.id
         AND d.provider IN (${DEVELOPMENT_ONLY_PROVIDER_NAMES.map(() => "?").join(",")}))
       AND NOT EXISTS (SELECT 1 FROM agreement_acceptances d WHERE d.case_id=k.id
         AND d.agreement_code=?)
     FOR SHARE`,
    [financial ? userId : caseId, CUSTOMER_AGREEMENT_CODE, ...versions,
      ...DEVELOPMENT_ONLY_PROVIDER_NAMES, DEVELOPMENT_AGREEMENT_CODE],
  );
  // One encrypted identity per case/type. A second unbound verified claim is
  // ambiguous even when its masked suffix happens to match.
  const identities = new Map();
  for (const row of rows) {
    if (!row.identityId || !Number(row.timely)) return false;
    if (row.kind === "aadhaar") {
      if (row.provider !== config.policy.aadhaarProvider || !Number(row.authenticated)) return false;
    } else if (row.kind !== "pan" || row.provider !== PRODUCTION_PAN_PROVIDER) return false;
    if (identities.has(row.kind) && identities.get(row.kind) !== row.identityId) return false;
    identities.set(row.kind, row.identityId);
  }
  return identities.size === 2;
}

export async function requireReviewEvidence(db, caseId) {
  if (getRuntimeEnvironment() === "production" && !(await hasProductionEvidence(db, { caseId })))
    throw new ApiError(409, "Current verified KYC evidence required", [], "KYC_EVIDENCE_REQUIRED");
}

export async function requireFinancialKyc(db, userId) {
  if (getRuntimeEnvironment() !== "production") return;
  if (typeof userId !== "string" || !/^[1-9]\d{0,19}$/.test(userId) ||
      BigInt(userId) > 18446744073709551615n || !(await hasProductionEvidence(db, { userId })))
    throw new ApiError(403, "Production KYC required", [], "FINANCIAL_KYC_REQUIRED");
}

export const requireCustomerFinancialKyc = asyncHandler(async (req, _res, next) => {
  await requireFinancialKyc(pool, req.user.id);
  next();
});
