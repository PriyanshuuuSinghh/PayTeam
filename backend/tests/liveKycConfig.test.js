import test from "node:test";
import assert from "node:assert/strict";
import { readLiveKycConfig, getKycConsent } from "../src/modules/kyc/liveKycConfig.js";
import { productionEnv, documentFixture } from "../src/modules/kyc/productionKyc.fixture.js";

test("production requires a matching reviewed deployment, customer terms, SMS and private media", () => {
  const load = (overrides = {}, fields = {}) => readLiveKycConfig(
    { ...productionEnv, ...overrides }, () => JSON.stringify({ ...documentFixture, ...fields }),
  );
  const config = load();
  assert.equal(config.policy.aadhaarProvider, "idto_digilocker_v1_prod_provider_trust");
  assert.deepEqual(config.policy.agreementVersions, ["v2", "v1"]);
  const local = { APP_ENV: "development", NODE_ENV: "development" };
  const reviewed = load(local);
  assert.equal(reviewed.policy.aadhaarProvider, "idto_digilocker_v1_reviewed_provider_trust");
  assert.deepEqual(reviewed.policy.acceptedAadhaarProviders, config.policy.acceptedAadhaarProviders);
  assert.throws(() => load({ ...local, IDTO_CLIENT_ID: "wrong" }));
  assert.throws(() => load({ ...local, IDTO_SKIP_XML_SIGNATURE_VERIFICATION: "true" }));
  assert.throws(() => load({ ...local, MOBIROUTE_KYC_TEMPLATE_ID: "" }));
  assert.ok(config.pan && config.bank && config.media && config.aadhaar);
  assert.equal(getKycConsent(config).policy, undefined);
  for (const invalid of [
    { IDTO_PROVIDER_MODE: "mock" }, { IDTO_SKIP_XML_SIGNATURE_VERIFICATION: "true" },
    { PUBLIC_BACKEND_URL: "https://other.example.test" }, { IDTO_CLIENT_ID: "other" },
    { PAYTEAM_KYC_DISCLOSURES_PATH: "" }, { MOBIROUTE_KYC_TEMPLATE_ID: "" },
    { CLOUDFLARE_R2_KYC_APPROVED: "false" }, { CLOUDFLARE_R2_PUBLIC_URL: "https://public.example.test" },
  ]) assert.throws(() => load(invalid));
  for (const invalid of [
    { production: null }, { mediaRetention: "" }, { agreement: null },
    { agreement: { ...documentFixture.agreement, code: "PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT" } },
    { production: { ...documentFixture.production, approvedPriorAgreementVersions: [""] } },
  ]) assert.throws(() => load({}, invalid));
});

// Configuration tests only; these are never used as live credentials or consent text.
const env = { PAYTEAM_LIVE_KYC_ENABLED:"true", APP_ENV:"development", IDTO_PROVIDER_MODE:"idto", IDTO_SKIP_XML_SIGNATURE_VERIFICATION:"false", IDTO_CLIENT_ID:"test", IDTO_API_KEY:"test", IDTO_BASE_URL:"https://prod.idto.ai", PUBLIC_BACKEND_URL:"https://test.example", IDTO_AADHAAR_XML_TRUSTED_CERT_PATH:"test.crt", PAYTEAM_KYC_DISCLOSURES_PATH:"test.json", CLOUDFLARE_R2_ACCESS_KEY_ID: "synthetic-key", CLOUDFLARE_R2_SECRET_ACCESS_KEY: "synthetic-secret", CLOUDFLARE_R2_ENDPOINT: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com", CLOUDFLARE_R2_BUCKET_NAME: "payteam-test", CLOUDFLARE_R2_KYC_APPROVED: "true" };
const text = "Configuration validation test content only.";
const doc = {version:"v1", disclosures:{aadhaar:text,pan:text,bank:text,media:text},mediaRetention:text,videoConsentScript:text,agreement:{code:"PAYTEAM_CUSTOMER_AGREEMENT",version:"v1",title:text,content:text}};
const read = d => () => JSON.stringify(d);
const cert = () => {};
test("live KYC disabled by default",()=>assert.equal(readLiveKycConfig({}),null));
test("real mode and development opt-in required",()=>{for(const overrides of [{APP_ENV:"production"},{NODE_ENV:"production"},{IDTO_PROVIDER_MODE:"mock"},{IDTO_SKIP_XML_SIGNATURE_VERIFICATION:"true"}]) assert.throws(()=>readLiveKycConfig({...env,...overrides},read(doc),cert),/requires development/);});
test("rejects unapproved hosts, insecure callbacks, and absent credentials",()=>{for(const overrides of [{IDTO_BASE_URL:"https://example.com"},{PUBLIC_BACKEND_URL:"http://localhost"},{PUBLIC_BACKEND_URL:"https://test.example/other"},{PUBLIC_BACKEND_URL:""},{IDTO_API_KEY:""}]) assert.throws(()=>readLiveKycConfig({...env,...overrides},read(doc),cert));});
test("default issuer signature mode requires a trusted certificate",()=>assert.throws(()=>readLiveKycConfig(env,read(doc),()=>{throw Error("bad");}),/trusted Aadhaar signing certificate/));
test("Aadhaar requires its own approved disclosure and version",()=>{for(const d of [{...doc,version:""},{...doc,disclosures:{}}])assert.throws(()=>readLiveKycConfig(env,read(d),cert),/disclosure/);});
test("Aadhaar can activate before later steps are configured",()=>{
  const result=readLiveKycConfig({...env,CLOUDFLARE_R2_ACCESS_KEY_ID:"",CLOUDFLARE_R2_SECRET_ACCESS_KEY:"",CLOUDFLARE_R2_ENDPOINT:""},read({version:"v1",disclosures:{aadhaar:text}}),cert);
  assert.equal(result.aadhaar,true); assert.equal(result.pan,false); assert.equal(result.bank,false); assert.equal(result.media,false); assert.equal(result.agreement,null);
});
test("missing media settings disable only media",()=>{for(const d of [{...doc,mediaRetention:""},{...doc,videoConsentScript:""},{...doc,disclosures:{...doc.disclosures,media:""}}]) {const result=readLiveKycConfig(env,read(d),cert);assert.equal(result.aadhaar,true);assert.equal(result.media,false);assert.equal(result.pan,true);}});
test("invalid or unapproved agreement stays unavailable",()=>{assert.equal(readLiveKycConfig(env,read({...doc,agreement:{...doc.agreement,code:"AQUAPAY_AGENT_AGREEMENT"}}),cert).agreement,null);assert.equal(readLiveKycConfig(env,read({...doc,agreement:null}),cert).agreement,null);assert.equal(readLiveKycConfig(env,read(doc),cert).agreement.version,"v1");});
test("complete valid configuration enables all provider steps",()=>{const result=readLiveKycConfig(env,read(doc),cert);for(const key of ["aadhaar","pan","bank","media"])assert.equal(result[key],true);});

test("explicit IDTO provider trust does not require a local Aadhaar certificate", () => {
  const result = readLiveKycConfig({...env, PAYTEAM_AADHAAR_TRUST_MODE:"idto_provider", IDTO_AADHAAR_XML_TRUSTED_CERT_PATH:""},read(doc),()=>{throw Error("must not call certificate validator");});
  assert.equal(result.aadhaarTrustMode,"idto_provider"); assert.equal(result.aadhaar,true);
});
test("no implicit downgrade and no invalid trust mode", () => {
  assert.throws(()=>readLiveKycConfig({...env,IDTO_AADHAAR_XML_TRUSTED_CERT_PATH:""},read(doc),cert),/TRUSTED_CERT_PATH/);
  assert.throws(()=>readLiveKycConfig({...env,PAYTEAM_AADHAAR_TRUST_MODE:"skip"},read(doc),cert),/Invalid PAYTEAM_AADHAAR_TRUST_MODE/);
});
test("provider trust rejects inconsistent environments, mock and global signature bypass",()=>{
  for (const overrides of [{APP_ENV:"production"},{NODE_ENV:"production"},{IDTO_PROVIDER_MODE:"mock"},{IDTO_SKIP_XML_SIGNATURE_VERIFICATION:"true"}]) assert.throws(()=>readLiveKycConfig({...env,PAYTEAM_AADHAAR_TRUST_MODE:"idto_provider",...overrides},read(doc),cert));
});


test("development uses built-in notices without an external file", () => {
  const config = readLiveKycConfig({...env, PAYTEAM_KYC_DISCLOSURES_PATH:"", PAYTEAM_AADHAAR_TRUST_MODE:"idto_provider", IDTO_AADHAAR_XML_TRUSTED_CERT_PATH:""}, () => { throw Error("no file should be read"); }, () => { throw Error("no certificate should be read"); });
  for (const key of ["aadhaar", "pan", "bank", "media"]) {
    assert.equal(config[key], true);
    assert.match(config.disclosures[key], /Development test/);
  }
  assert.equal(config.agreement.code, "PAYTEAM_DEVELOPMENT_KYC_ACKNOWLEDGEMENT");
  assert.equal(config.agreement.version, "dev-v1");
  assert.match(config.agreement.content, /not a production customer agreement/);
  assert.match(config.mediaRetention, /Automatic deletion is not implemented/);
});
test("built-in notices do not bypass R2 credential requirements", () => {
  for (const key of ["CLOUDFLARE_R2_ACCESS_KEY_ID", "CLOUDFLARE_R2_SECRET_ACCESS_KEY", "CLOUDFLARE_R2_ENDPOINT", "CLOUDFLARE_R2_BUCKET_NAME", "CLOUDFLARE_R2_KYC_APPROVED"]) {
    const config = readLiveKycConfig({...env, PAYTEAM_KYC_DISCLOSURES_PATH:"", [key]:""}, undefined, cert);
    assert.equal(config.media, false);
    assert.equal(config.pan, true);
    assert.equal(config.bank, true);
  }
});
test("explicit disclosure override is honored and a bad override fails closed", () => {
  assert.equal(readLiveKycConfig(env, read(doc), cert).agreement.code, "PAYTEAM_CUSTOMER_AGREEMENT");
  assert.throws(() => readLiveKycConfig(env, () => "not json", cert), /override/);
});
test("built-in development document cannot activate production or mock KYC", () => {
  for (const overrides of [{APP_ENV:"production"},{NODE_ENV:"production"},{IDTO_PROVIDER_MODE:"mock"},{IDTO_SKIP_XML_SIGNATURE_VERIFICATION:"true"}]) {
    assert.throws(() => readLiveKycConfig({...env, PAYTEAM_KYC_DISCLOSURES_PATH:"", ...overrides}, undefined, cert), /requires development/);
  }
});

test("KYC consent projection excludes capability flags and provider secrets", () => {
  const config = readLiveKycConfig({...env, CLOUDFLARE_R2_ACCESS_KEY_ID: ""}, read(doc), cert);
  assert.equal(config.media, false);
  assert.deepEqual(getKycConsent(config), {
    consentVersion: "v1", disclosures: doc.disclosures,
    mediaRetention: doc.mediaRetention, videoConsentScript: doc.videoConsentScript,
  });
  assert.deepEqual(getKycConsent(null), {
    consentVersion: null, disclosures: null, mediaRetention: null, videoConsentScript: null,
  });
});
