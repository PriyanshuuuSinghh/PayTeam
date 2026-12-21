// Synthetic configuration for isolated tests only.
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
