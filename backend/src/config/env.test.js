import assert from "node:assert/strict";
import { test } from "node:test";

import {
  getDigilockerCallbackUrl,
  getPublicBackendUrl,
  validateProductionIntegrations,
} from "./env.js";

const PRODUCTION_ENV = Object.freeze({
  APP_ENV: "production",
  CORS_ORIGINS: "https://app.example.test",
  CLOUDINARY_CLOUD_NAME: "synthetic-cloud",
  CLOUDINARY_API_KEY: "synthetic-key",
  CLOUDINARY_API_SECRET: "synthetic-secret",
  IDTO_PROVIDER_MODE: "idto",
  IDTO_BASE_URL: "https://prod.idto.ai",
  IDTO_CLIENT_ID: "synthetic-client",
  IDTO_API_KEY: "synthetic-key",
  PUBLIC_BACKEND_URL: "https://api.example.test",
});

test("DigiLocker callback URL is derived from the public backend origin and keeps the exact path", () => {
  assert.equal(
    getDigilockerCallbackUrl({
      PUBLIC_BACKEND_URL: "https://api.example.test",
    }),
    "https://api.example.test/api/kyc/digilocker/callback",
  );
  assert.equal(
    getDigilockerCallbackUrl({
      PUBLIC_BACKEND_URL: "https://api.example.test/",
    }),
    "https://api.example.test/api/kyc/digilocker/callback",
  );
  assert.equal(
    getPublicBackendUrl({
      PUBLIC_BACKEND_URL: "https://api.example.test:8443",
    }),
    "https://api.example.test:8443",
  );
});

test("callback configuration fails closed when the public backend origin is missing or invalid", () => {
  assert.throws(
    () => getDigilockerCallbackUrl({}),
    /PUBLIC_BACKEND_URL is required/,
  );
  for (const value of [
    "",
    "not-a-url",
    "http://api.example.test",
    "https://api.example.test/api",
    "https://api.example.test?source=test",
    "https://api.example.test#fragment",
    "https://user:password@api.example.test",
  ]) {
    assert.throws(
      () => getDigilockerCallbackUrl({ PUBLIC_BACKEND_URL: value }),
      /PUBLIC_BACKEND_URL/,
    );
  }
});

test("production IDTO validation requires a valid HTTPS public backend URL", () => {
  assert.equal(validateProductionIntegrations(PRODUCTION_ENV), true);
  assert.throws(
    () =>
      validateProductionIntegrations({
        ...PRODUCTION_ENV,
        PUBLIC_BACKEND_URL: "",
      }),
    /PUBLIC_BACKEND_URL is required/,
  );
  assert.throws(
    () =>
      validateProductionIntegrations({
        ...PRODUCTION_ENV,
        PUBLIC_BACKEND_URL: "http://api.example.test",
      }),
    /PUBLIC_BACKEND_URL must be an HTTPS origin/,
  );
});
