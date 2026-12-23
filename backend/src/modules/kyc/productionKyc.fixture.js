// Synthetic configuration for isolated tests only.
import fs from "node:fs";
import { mock } from "node:test";
import { getLiveKycConfig } from "./liveKycConfig.js";

// Synthetic onboarding configuration for admin approval tests.
export function loadReviewedKycFixture() {
  const previous = process.env;
  const read = fs.readFileSync;
  const fixture = mock.method(fs, "readFileSync", (path, ...args) =>
    path === productionEnv.PAYTEAM_KYC_DISCLOSURES_PATH ? JSON.stringify(documentFixture) : read(path, ...args));
  try {
    process.env = { ...previous, ...productionEnv, APP_ENV: "development", NODE_ENV: "development" };
    if (!getLiveKycConfig()?.policy) throw new Error("Reviewed KYC fixture was not loaded");
  } finally {
    process.env = previous;
    fixture.mock.restore();
  }
}

export async function approveFixtureKyc(db, userId, reviewerId) {
  const [{ insertId: caseId }] = await db.execute(
    "INSERT INTO kyc_cases (user_id,status,current_step,steps_completed,submitted_at,reviewed_at) VALUES (?, 'approved',7,7,NOW()-INTERVAL 1 HOUR,NOW())", [userId]);
  await db.execute(`INSERT INTO kyc_status_history (case_id,old_status,new_status,actor_user_id)
    VALUES (?,'submitted','approved',?)`, [caseId, reviewerId]);
  for (let step = 1; step <= 7; step++) {
    await db.execute(`INSERT INTO kyc_steps (case_id,step_number,status,completed_at)
      VALUES (?,?,'completed',NOW()-INTERVAL 1 HOUR)`, [caseId, step]);
  }
  await db.execute(`INSERT INTO agreement_acceptances (case_id,agreement_code,agreement_version,accepted_at)
    VALUES (?,'PAYTEAM_CUSTOMER_AGREEMENT','v2',NOW()-INTERVAL 1 DAY)`, [caseId]);
  await db.execute(`INSERT INTO bank_accounts (case_id,account_holder_name,ifsc_code,account_number_encrypted,
    account_number_last4,verification_status,provider_reference,verified_at)
    VALUES (?,'Fixture','TEST0000123','fixture','1234','verified','test-bank',NOW()-INTERVAL 1 DAY)`, [caseId]);
  for (const [kind, provider] of [["aadhaar","idto_digilocker_v1_prod_provider_trust"], ["pan","idto_pan_lite_prod"]]) {
    const [{ insertId: id }] = await db.execute(`INSERT INTO kyc_verifications
      (case_id,verification_type,provider,status,verified_at) VALUES (?,?,?,'verified',NOW()-INTERVAL 1 DAY)`,
      [caseId, kind, provider]);
    await db.execute(`INSERT INTO kyc_identity_data (user_id,case_id,verification_id,identity_type,
      payload_ciphertext,payload_iv,payload_authentication_tag,encryption_key_version)
      VALUES (?,?,?,?,'fixture',RANDOM_BYTES(12),RANDOM_BYTES(16),1)`, [userId,caseId,id,kind]);
    if (kind === "aadhaar") await db.execute(`INSERT INTO kyc_digilocker_sessions
      (session_uuid,user_id,case_id,verification_id,verification_type,provider,authorization_session_hash,
       authorization_state_hash,authorization_code_hash,code_verifier_hash,state_expires_at,status,
       provider_init_status,provider_init_code,consumed_at,verified_at)
      VALUES (UUID(),?,?,?,'aadhaar',?,SHA2(UUID(),256),SHA2(UUID(),256),SHA2(UUID(),256),SHA2(UUID(),256),
        NOW(),'verified','success','1000',NOW()-INTERVAL 2 DAY,NOW()-INTERVAL 1 DAY)`, [userId,caseId,id,provider]);
  }
}

export function verifiedKycRows() {
  return [Array.from({ length: 7 }, (_, index) => {
    const step = { ownerId: "2", stepNumber: index + 1, bankVerified: 1, agreementVersion: "v2", timely: 1,
      kycId: "25", kycReviewedAt: "2025-01-01", kycStatus: "approved", status: "active", role: "US" };
    return [
      { ...step, kind: "aadhaar", identityId: "1", sessionProvider: "idto_digilocker_v1_prod_provider_trust", provider: "idto_digilocker_v1_prod_provider_trust" },
      { ...step, kind: "pan", identityId: "2", provider: "idto_pan_lite_prod" },
    ];
  }).flat()];
}

export const productionEnv = {
  APP_ENV: "production", NODE_ENV: "production", PAYTEAM_LIVE_KYC_ENABLED: "true",
  PAYTEAM_KYC_DISCLOSURES_PATH: "synthetic-kyc.json", PAYTEAM_AADHAAR_TRUST_MODE: "idto_provider",
  IDTO_PROVIDER_MODE: "idto", IDTO_CLIENT_ID: "fixture", IDTO_API_KEY: "fixture",
  IDTO_BASE_URL: "https://prod.idto.ai", PUBLIC_BACKEND_URL: "https://host.example.test",
  CLOUDFLARE_R2_KYC_APPROVED: "true", CLOUDFLARE_R2_ACCESS_KEY_ID: "fixture",
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: "fixture", CLOUDFLARE_R2_BUCKET_NAME: "payteam-test",
  CLOUDFLARE_R2_ENDPOINT: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
  MOBIROUTE_API_URL: "https://sms.example.test/bulksms.php", MOBIROUTE_USERNAME: "fixture",
  MOBIROUTE_PASSWORD: "fixture", MOBIROUTE_TYPE: "TEXT", MOBIROUTE_SENDER_ID: "fixture",
  MOBIROUTE_ENTITY_ID: "fixture", MOBIROUTE_KYC_TEMPLATE_ID: "fixture",
  MOBIROUTE_KYC_OTP_TEMPLATE: "Test code {{OTP}}",
};

const text = "Synthetic content for configuration tests only.";
export const documentFixture = {
  version: "v2", mediaRetention: text, videoConsentScript: text,
  disclosures: { aadhaar: text, pan: text, bank: text, media: text },
  agreement: { code: "PAYTEAM_CUSTOMER_AGREEMENT", version: "v2", title: text, content: text },
  production: {
    idtoClientId: "fixture", callbackUrl: "https://host.example.test/api/kyc/digilocker/callback",
    aadhaarTrustMode: "idto_provider", approvedPriorAgreementVersions: ["v1"],
  },
};
