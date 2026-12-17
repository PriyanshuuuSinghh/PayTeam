import fs from "node:fs";
import { X509Certificate } from "node:crypto";
import { getDigilockerCallbackUrl, getRuntimeEnvironment, isDevelopmentEnvironment } from "../../config/env.js";
import ApiError from "../../utils/ApiError.js";
import { getR2Config } from "../../config/r2.js";
import { createMobirouteOtpSender } from "../auth/mobirouteLoginSms.js";

const steps = ["aadhaar", "pan", "bank", "media"];
export const validVersion = v => typeof v === "string" && /^[A-Za-z0-9._-]{1,50}$/.test(v);
const validText = v => typeof v === "string" && v.trim().length >= 20 && v.length <= 40000;

// Built-in notices for explicitly authorized live-provider development testing only.
// These are not production terms or a substitute for a reviewed retention policy.
export const DEVELOPMENT_AGREEMENT_CODE = "PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT";
export const CUSTOMER_AGREEMENT_CODE = "PAYTEAM_CUSTOMER_AGREEMENT";
const developmentDocument = Object.freeze({
  version: "dev-v2",
  disclosures: Object.freeze({
    aadhaar: "Development test: I authorize PayTeam to retrieve my Aadhaar identity details through IDTO and DigiLocker and use them to verify my identity and update my registered name.",
    pan: "Development test: I authorize PayTeam to verify my PAN through IDTO and compare the returned name with my verified Aadhaar name.",
    bank: "Development test: I authorize PayTeam to send my account number and IFSC to IDTO for bank verification and store the verification result.",
    media: "Development test: I authorize PayTeam to collect my selfie, shop photo and recorded video with audio and store them using private Cloudflare R2 uploads for KYC review.",
  }),
  mediaRetention: "Uploaded media is stored in the configured private Cloudflare R2 bucket. Automatic deletion is not implemented; authorized test operators must manage retention and cleanup. Do not submit another person's documents or images.",
  videoConsentScript: "I am participating in an authorized PayTeam development KYC test. I consent to this recording and confirm that the information I have supplied is my own.",
  agreement: Object.freeze({
    code: DEVELOPMENT_AGREEMENT_CODE,
    version: "dev-v1",
    title: "PayTeam development KYC acknowledgement",
    content: "I confirm that I am an authorized test participant, that the identity and bank details I submitted are my own, and that I consent to the information and media being reviewed for this development test. I understand that this is a test acknowledgement, not a production customer agreement, and that submission does not authorize payments or financial services.",
  }),
});

function isMediaStorageReady(env) {
  try {
    getR2Config(env);
    return true;
  } catch {
    return false;
  }
}

function verifyCertificate(path) {
  const certificate = new X509Certificate(fs.readFileSync(path));
  if (certificate.publicKey.asymmetricKeyType !== "rsa" || Date.now() < Date.parse(certificate.validFrom) || Date.now() > Date.parse(certificate.validTo)) throw new Error("Invalid certificate");
}

// Keep historical provenance. Only the full reviewed policy may issue either set.
const productionAadhaarProviders = Object.freeze({
  idto_provider: "idto_digilocker_v1_prod_provider_trust",
  issuer_signature: "idto_digilocker_v1_prod_issuer_signature",
});

const reviewedAadhaarProviders = Object.freeze({
  idto_provider: "idto_digilocker_v1_reviewed_provider_trust",
  issuer_signature: "idto_digilocker_v1_reviewed_issuer_signature",
});

// A reviewed session and its result may use different deployment labels.
// Both must attest to the same approved trust method.
export function matchesAadhaarSession(provider, sessionProvider) {
  return Object.keys(productionAadhaarProviders).some(mode => {
    const aliases = [productionAadhaarProviders[mode], reviewedAadhaarProviders[mode]];
    return aliases.includes(provider) && aliases.includes(sessionProvider);
  });
}

// The deployment-controlled document binds the reviewed tenant and callback to
// one trust method. These settings are never part of the public consent response.
function financialPolicy(doc, env, callback, mode) {
  const policy = doc.production;
  if (policy?.callbackUrl !== callback.href || policy.idtoClientId !== env.IDTO_CLIENT_ID ||
      policy.aadhaarTrustMode !== mode || env.PAYTEAM_AADHAAR_TRUST_MODE !== mode ||
      ["localhost", "127.0.0.1", "[::1]"].includes(callback.hostname)) {
    throw new Error("Production KYC requires the reviewed IDTO tenant, callback URL and trust mode");
  }
  return Object.freeze({
    ...approvedEvidence(doc),
    aadhaarProvider: env.APP_ENV === "production" ? productionAadhaarProviders[mode] : reviewedAadhaarProviders[mode],
  });
}

// The only parts of an explicitly configured document that constrain existing
// approvals are its reviewed trust method and accepted agreement versions.
function approvedEvidence({ production, agreement }) {
  const mode = production?.aadhaarTrustMode;
  if (!Object.hasOwn(productionAadhaarProviders, mode) ||
      agreement?.code !== CUSTOMER_AGREEMENT_CODE || !validVersion(agreement.version))
    throw new Error("Invalid reviewed KYC trust mode or customer agreement");
  const prior = production.approvedPriorAgreementVersions ?? [];
  if (!Array.isArray(prior) || !prior.every(validVersion))
    throw new Error("Invalid approved prior agreement versions");
  return Object.freeze({
    acceptedAadhaarProviders: Object.freeze([productionAadhaarProviders[mode], reviewedAadhaarProviders[mode]]),
    agreementVersions: Object.freeze([...new Set([agreement.version, ...prior])]),
  });
}

// These provider identifiers are written only after reviewed verification.
// Without a configured restriction the audited approval binds the accepted terms.
const storedEvidence = Object.freeze({
  acceptedAadhaarProviders: Object.freeze([
    ...Object.values(productionAadhaarProviders), ...Object.values(reviewedAadhaarProviders),
  ]),
  agreementVersions: null,
});

let configuredEvidence;
export function getApprovedEvidence() {
  if (runtimeConfig?.policy) return runtimeConfig.policy;
  const path = process.env.PAYTEAM_KYC_DISCLOSURES_PATH?.trim();
  if (!path) return storedEvidence;
  if (configuredEvidence?.path !== path) {
    try {
      const doc = JSON.parse(fs.readFileSync(path, "utf8"));
      configuredEvidence = { path, value: approvedEvidence(doc) };
    } catch {
      throw new ApiError(503, "Check the configured KYC agreement versions and Aadhaar trust mode",
        [], "FINANCIAL_KYC_CONFIG_INVALID");
    }
  }
  return configuredEvidence.value;
}

export function readLiveKycConfig(env = process.env, read = fs.readFileSync, checkCertificate = verifyCertificate) {
  if (env.PAYTEAM_LIVE_KYC_ENABLED !== "true") return null;
  const production = env.APP_ENV === "production" && env.NODE_ENV === "production";
  if ((!production && !isDevelopmentEnvironment(env)) || env.IDTO_PROVIDER_MODE !== "idto" || String(env.IDTO_SKIP_XML_SIGNATURE_VERIFICATION || "false").toLowerCase() !== "false") {
    throw new Error("Live KYC requires development or configured production, IDTO mode and no global XML signature bypass");
  }
  for (const key of ["IDTO_CLIENT_ID", "IDTO_API_KEY", "IDTO_BASE_URL", "PUBLIC_BACKEND_URL"]) {
    if (!env[key]?.trim()) throw new Error(`Live KYC requires ${key}`);
  }
  let base, callback;
  try { base = new URL(env.IDTO_BASE_URL); } catch { throw new Error("Invalid live IDTO URL configuration"); }
  try { callback = new URL(getDigilockerCallbackUrl(env)); } catch (error) { throw new Error(`Invalid live callback configuration: ${error.message}`); }
  if (base.origin !== "https://prod.idto.ai" || base.pathname !== "/" || base.username || base.password || base.search || base.hash || callback.protocol !== "https:" || callback.username || callback.password || callback.search || callback.hash || callback.pathname !== "/api/kyc/digilocker/callback") throw new Error("Live KYC requires approved HTTPS IDTO and callback URLs");
  const aadhaarTrustMode = env.PAYTEAM_AADHAAR_TRUST_MODE?.trim() || "issuer_signature";
  if (!["issuer_signature", "idto_provider"].includes(aadhaarTrustMode)) throw new Error("Invalid PAYTEAM_AADHAAR_TRUST_MODE");
  if (aadhaarTrustMode === "issuer_signature") {
    if (!env.IDTO_AADHAAR_XML_TRUSTED_CERT_PATH?.trim()) throw new Error("Live KYC requires IDTO_AADHAAR_XML_TRUSTED_CERT_PATH");
    try { checkCertificate(env.IDTO_AADHAAR_XML_TRUSTED_CERT_PATH); } catch { throw new Error("Configure a valid independently trusted Aadhaar signing certificate"); }
  }
  // An existing approved document can still be used explicitly. Normal development
  // requires no external disclosure file. Never silently replace an invalid override.
  const documentPath = env.PAYTEAM_KYC_DISCLOSURES_PATH?.trim();
  if (production && !documentPath) throw new Error("Production requires PAYTEAM_KYC_DISCLOSURES_PATH");
  let doc = developmentDocument;
  if (documentPath) {
    try { doc = JSON.parse(read(documentPath, "utf8")); } catch { throw new Error("PayTeam KYC disclosure override is missing or invalid"); }
  }
  if (!validVersion(doc?.version) || !validText(doc?.disclosures?.aadhaar)) throw new Error("Approved Aadhaar disclosure and version are required");
  const disclosures = Object.freeze(Object.fromEntries(steps.filter(key => validText(doc.disclosures?.[key])).map(key => [key, doc.disclosures[key].trim()])));
  const mediaReady = Boolean(disclosures.media && validText(doc.mediaRetention) && validText(doc.videoConsentScript) &&
    isMediaStorageReady(env));
  const a = doc.agreement;
  const expectedAgreementCode = documentPath ? CUSTOMER_AGREEMENT_CODE : DEVELOPMENT_AGREEMENT_CODE;
  const agreement = a?.code === expectedAgreementCode && validVersion(a.version) && typeof a.title === "string" && a.title.trim() && a.title.length <= 200 && validText(a.content)
    ? Object.freeze({ code: a.code, version: a.version, title: a.title.trim(), content: a.content.trim() }) : null;
  let policy = null;
  if (production || (documentPath && Object.hasOwn(doc, "production"))) {
    if (!agreement || !disclosures.pan || !disclosures.bank || !mediaReady || env.CLOUDFLARE_R2_PUBLIC_URL?.trim())
      throw new Error("Production requires complete KYC disclosures, customer agreement and approved private R2");
    policy = financialPolicy(doc, env, callback, aadhaarTrustMode);
    createMobirouteOtpSender({ purpose: "kyc", env });
  }
  return Object.freeze({
    version: doc.version, disclosures, aadhaarTrustMode, agreement, policy,
    aadhaar: true, pan: Boolean(disclosures.pan), bank: Boolean(disclosures.bank),
    media: mediaReady,
    mediaRetention: validText(doc.mediaRetention) ? doc.mediaRetention.trim() : null,
    videoConsentScript: validText(doc.videoConsentScript) ? doc.videoConsentScript.trim() : null,
  });
}

let runtimeConfig;
export function getLiveKycConfig() {
  if (runtimeConfig === undefined) runtimeConfig = readLiveKycConfig();
  return runtimeConfig;
}

// Apply the same provider and review checks whenever a reviewed deployment
// is collecting evidence. Production also fails closed with no configuration.
export function requiresReviewedKyc(env = process.env) {
  return getRuntimeEnvironment(env) === "production" || Boolean(getLiveKycConfig()?.policy);
}

// Imported submissions must not enter review on a deployment without approved terms.
export function requireKycReviewConfig(_req, _res, next) {
  if (getRuntimeEnvironment() === "production" && !getLiveKycConfig()?.agreement)
    return next(new ApiError(503, "KYC review is unavailable", [], "KYC_INTEGRATION_UNAVAILABLE"));
  next();
}

// Only public, approved consent information; never expose provider settings.
export function getKycConsent(config = getLiveKycConfig()) {
  return {
    consentVersion: config?.version ?? null,
    disclosures: config?.disclosures ?? null,
    mediaRetention: config?.mediaRetention ?? null,
    videoConsentScript: config?.videoConsentScript ?? null,
  };
}
