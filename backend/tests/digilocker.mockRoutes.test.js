import "../src/modules/auth/setupEnv.js";
import assert from "node:assert/strict";
import express from "express";
import { test } from "node:test";

process.env.APP_ENV = "test";
process.env.IDTO_PROVIDER_MODE = "mock";
process.env.IDTO_SKIP_XML_SIGNATURE_VERIFICATION = "false";
process.env.IDTO_MOCK_BASE_URL = "http://127.0.0.1:3000";
process.env.PAYTEAM_LIVE_KYC_ENABLED = "false";

const { default: kycRoutes } = await import("../src/modules/kyc/kyc.routes.js");
const { default: aadhaarRoutes, createAadhaarRoutes } =
  await import("../src/modules/kyc/document-verification/aadhaar/aadhaar.routes.js");
const { default: digilockerRoutes } = await import("../src/modules/kyc/document-verification/digilocker/digilocker.routes.js");
const { default: panRoutes, createPanRoutes } =
  await import("../src/modules/kyc/document-verification/pan/pan.routes.js");

async function checkRoutes(router, requests) {
  const app = express();
  app.use(express.json());
  app.use("/api/kyc", router);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  try {
    const address = server.address();
    for (const [method, path, expectedStatus] of requests) {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
        method,
      });
      assert.equal(response.status, expectedStatus, `${method} ${path}`);
      await response.text();
    }
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

test("Disabled integrations require authentication; provider callback and mock routes stay unmounted", async () => {
  await checkRoutes(kycRoutes, [
    ["GET", "/api/kyc/capabilities", 404],
    ["GET", "/api/kyc/submit", 404],
    ["GET", "/api/kyc/submission-status", 404],
    ["GET", "/api/kyc/status?includeSubmission=true", 401],
    [
      "GET",
      "/api/kyc/digilocker/mock-authorize?state=state&document=ADHAR",
      404,
    ],
    ["POST", "/api/kyc/digilocker/aadhaar/initiate", 401],
    ["GET", "/api/kyc/digilocker/aadhaar/status/", 401],
    ["GET", "/api/kyc/digilocker/callback", 404],
    ["POST", "/api/kyc/pan/verify", 401],
    ["PUT", "/api/kyc/bank-details", 404],
    ["POST", "/api/kyc/media/restart", 401],
  ]);
});

test("Isolated document routers retain mock authorization validation and bearer authentication", async () => {
  const isolated = express.Router();
  isolated.use(aadhaarRoutes, digilockerRoutes, panRoutes);
  await checkRoutes(isolated, [
    [
      "GET",
      "/api/kyc/digilocker/mock-authorize?state=state&document=ADHAR",
      400,
    ],
    ["POST", "/api/kyc/digilocker/aadhaar/initiate", 401],
    ["GET", "/api/kyc/digilocker/aadhaar/status/", 401],
    ["POST", "/api/kyc/pan/verify", 401],
    ["PUT", "/api/kyc/bank-details", 404],
    ["POST", "/api/kyc/media/restart", 404],
  ]);
});

// A live router receives the parent-composed authentication/consent guard.
// Reject before validation/provider calls; each guard must run exactly once.
test("Live document route factories execute the supplied guard once", async () => {
  let authenticationCalls = 0;
  let consentCalls = 0;
  const authenticate = (_req, _res, next) => {
    authenticationCalls += 1;
    next();
  };
  const denyConsent = (_req, res) => {
    consentCalls += 1;
    res.sendStatus(403);
  };
  const guard = [authenticate, denyConsent];
  const isolated = express.Router();
  isolated.use(createAadhaarRoutes(guard), createPanRoutes(guard));
  await checkRoutes(isolated, [
    ["POST", "/api/kyc/digilocker/aadhaar/initiate", 403],
    ["GET", "/api/kyc/digilocker/aadhaar/status/", 403],
    ["POST", "/api/kyc/pan/verify", 403],
  ]);
  assert.equal(authenticationCalls, 3);
  assert.equal(consentCalls, 3);
});
