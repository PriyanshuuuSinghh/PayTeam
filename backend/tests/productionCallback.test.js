import "../src/modules/auth/setupEnv.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { productionEnv, documentFixture } from "../src/modules/kyc/productionKyc.fixture.js";
import { createDigilockerModel } from "../src/modules/kyc/document-verification/digilocker/digilocker.model.js";
import { createDigilockerService } from "../src/modules/kyc/document-verification/digilocker/digilocker.service.js";
import { createDigilockerStateStore } from "../src/modules/kyc/document-verification/digilocker/digilockerStateStore.js";
import { createAadhaarService } from "../src/modules/kyc/document-verification/aadhaar/aadhaar.service.js";

const xml = fs.readFileSync(new URL("../src/modules/kyc/document-verification/digilocker/fixtures/aadhaar.xml", import.meta.url), "utf8");

test("production provider trust binds initiation, consent, encrypted identity and single-use callback", async t => {
  const values = { ...productionEnv,
    KYC_IDENTITY_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
    KYC_IDENTITY_PROD_ENCRYPTION_KEY_V1: randomBytes(32).toString("base64"),
    KYC_PROVIDER_SESSION_ENCRYPTION_ACTIVE_KEY_VERSION: "1",
    KYC_PROVIDER_SESSION_PROD_ENCRYPTION_KEY_V1: randomBytes(32).toString("base64"),
  };
  const previous = { ...process.env };
  Object.assign(process.env, values);
  t.after(() => {
    for (const key of Object.keys(values)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  t.mock.method(fs, "readFileSync", path => {
    assert.equal(path, productionEnv.PAYTEAM_KYC_DISCLOSURES_PATH);
    return JSON.stringify(documentFixture);
  });
  let session, reference, identity, pendingReference, verifiedProvider;
  const db = {
    async getConnection() { return this; },
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async execute(sql, args) {
      if (sql.includes("FROM users")) return [[{ id: "52", status: "active" }]];
      if (sql.includes("FROM kyc_cases")) return [[{ id: "13", user_id: "52", status: "pending" }]];
      if (sql.includes("COUNT(*)")) return [[{ steps_completed: 2 }]];
      if (sql.includes("FROM kyc_steps")) return [[{ status: args[1] === 1 ? "completed" : "pending" }]];
      if (sql.includes("FROM kyc_verifications"))
        return pendingReference ? [[{ status: "pending", provider_reference: pendingReference }]] : [[]];
      if (sql.includes("INSERT INTO kyc_verifications")) {
        pendingReference = args[3];
        return [{ insertId: 31 }];
      }
      if (sql.includes("INSERT INTO kyc_digilocker_sessions")) {
        session = { id: 1, status: "pending", session_uuid: args[0], user_id: args[1],
          case_id: args[2], verification_id: args[3], verification_type: args[4], provider: args[5],
          authorization_session_hash: args[6], authorization_state_hash: args[7], state_expires_at: args[8] };
      } else if (sql.includes("SET provider_init_status")) {
        [session.provider_init_status, session.provider_init_code] = args;
      } else if (sql.includes("FROM kyc_digilocker_sessions")) {
        if (sql.includes("WHERE authorization_state_hash") && args[0] !== session.authorization_state_hash)
          return [[]];
        return [[{ ...session, ...reference }]];
      } else if (sql.includes("SET status = 'processing'")) {
        session.status = "processing";
        [session.authorization_code_hash, session.code_verifier_hash] = args;
      } else if (sql.includes("SET reference_key_ciphertext = ?")) {
        reference = { reference_key_ciphertext: args[0], reference_key_iv: args[1],
          reference_key_authentication_tag: args[2], reference_key_version: args[3], reference_expires_at: args[4] };
      } else if (sql.includes("INSERT INTO kyc_identity_data")) identity = args;
      else if (sql.includes("UPDATE kyc_verifications") && sql.includes("SET provider =")) verifiedProvider = args[0];
      else if (sql.includes("UPDATE kyc_digilocker_sessions") && sql.includes("SET status = 'verified'"))
        session.status = "verified";
      return [{ affectedRows: 1 }];
    },
  };
  const response = { status: "success", reference_key: "fixture-key",
    expires_at: new Date(Date.now() + 60000).toISOString(), user_consent: "true" };
  const provider = {
    mode: "idto",
    async initiateSession({ state, redirect_url }) {
      assert.equal(redirect_url, documentFixture.production.callbackUrl);
      return { status: "success", code: 1000, url: "https://digilocker.idto.ai/?state=" + state };
    },
    getReference: t.mock.fn(async () => response),
    fetchAadhaar: t.mock.fn(async body => {
      assert.equal(body.reference_key, response.reference_key);
      return xml;
    }),
  };
  const model = createDigilockerModel({ dbPool: db });
  const stateStore = createDigilockerStateStore({ dbPool: db });
  const digilocker = createDigilockerService({ provider, model, stateStore });
  const aadhaar = createAadhaarService({ digilocker, model });
  async function initiate() {
    pendingReference = null;
    const result = await aadhaar.initiateVerification("52", { consent: true });
    return { state: new URL(result.authorizationUrl).searchParams.get("state"),
      code: "fixture-code", code_verifier: "v".repeat(43) };
  }
  const legacy = await initiate();
  session.provider = "idto_digilocker_v1";
  await assert.rejects(digilocker.completeCallback(legacy), { code: "INVALID_OR_EXPIRED_STATE" });
  assert.equal(provider.getReference.mock.callCount(), 0);
  response.user_consent = "false";
  await assert.rejects(digilocker.completeCallback(await initiate()), { code: "INVALID_REFERENCE_RESPONSE" });
  assert.equal(provider.fetchAadhaar.mock.callCount(), 0);
  response.user_consent = "true";
  const input = await initiate();
  assert.equal((await digilocker.completeCallback(input)).verificationStatus, "verified");
  assert.equal(verifiedProvider, "idto_digilocker_v1_prod_provider_trust");
  assert.deepEqual(identity.slice(0, 4), ["52", "13", "31", "aadhaar"]);
  assert.ok(Buffer.isBuffer(identity[4]) && !identity[4].includes("123456789012"));
  await assert.rejects(digilocker.completeCallback(input), { code: "INVALID_OR_EXPIRED_STATE" });
  assert.equal(provider.getReference.mock.callCount(), 2);
  assert.equal(provider.fetchAadhaar.mock.callCount(), 1);
});
