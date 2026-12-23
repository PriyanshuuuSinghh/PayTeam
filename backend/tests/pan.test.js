import test from "node:test";
import assert from "node:assert/strict";
import "../src/modules/auth/setupEnv.js";
import app from "../src/app.js";
import panController from "../src/modules/kyc/document-verification/pan/pan.controller.js";
import panService from "../src/modules/kyc/document-verification/pan/pan.service.js";

import {
  createPanDocumentProvider,
  createRealPanDocumentProvider,
  PAN_ENDPOINTS,
} from "../src/modules/kyc/document-verification/pan/pan.provider.js";

const env = {
  APP_ENV: "test",
  IDTO_PROVIDER_MODE: "idto",
  IDTO_BASE_URL: "https://prod.idto.ai",
  IDTO_CLIENT_ID: "synthetic-client",
  IDTO_API_KEY: "synthetic-key",
};

test("PAN Lite provider sends the documented POST request and authenticated headers", async () => {
  const calls = [];
  const provider = createRealPanDocumentProvider({
    env,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(
        JSON.stringify({
          status: "success",
          error_code: null,
          data: {
            pan: "ABCDE1234F",
            name: "Rahul Kumar Sharma",
            dob: "1998-05-20",
            name_match: "Y",
            dob_match: "Y",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const body = {
    pan: "ABCDE1234F",
    name: "Rahul Kumar Sharma",
    dob: "1998-05-20",
  };
  const response = await provider.verifyPanLite(body);
  assert.equal(response.data.pan, body.pan);
  assert.equal(calls[0].url, `https://prod.idto.ai${PAN_ENDPOINTS.panLite}`);
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["X-Client-ID"], env.IDTO_CLIENT_ID);
  assert.equal(calls[0].options.headers["X-API-KEY"], env.IDTO_API_KEY);
  assert.equal(calls[0].options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].options.body), body);
  assert.equal(
    Object.hasOwn(calls[0].options.headers, "Idempotency-Key"),
    false,
  );
});

test("PAN provider preserves only allowlisted provider error metadata", async () => {
  const provider = createRealPanDocumentProvider({
    env,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ error_code: "IDTO_006", message: "limited" }),
        {
          status: 429,
          headers: { "content-type": "application/json" },
        },
      ),
  });
  await assert.rejects(provider.verifyPanLite({}), (error) => {
    assert.equal(error.statusCode, 429);
    assert.equal(error.responseMetadata.providerErrorCode, "IDTO_006");
    assert.equal(
      JSON.stringify(error.responseMetadata).includes("limited"),
      false,
    );
    return true;
  });
});

test("PAN provider sanitizes timeout, invalid JSON and provider HTTP errors", async (t) => {
  await t.test("timeout", async () => {
    const provider = createRealPanDocumentProvider({
      env,
      fetchImpl: async () => {
        const error = new Error("timeout");
        error.name = "AbortError";
        throw error;
      },
    });
    await assert.rejects(provider.verifyPanLite({}), { code: "IDTO_TIMEOUT" });
  });
  await t.test("invalid JSON", async () => {
    const provider = createRealPanDocumentProvider({
      env,
      fetchImpl: async () =>
        new Response("not-json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    await assert.rejects(provider.verifyPanLite({}), {
      code: "IDTO_INVALID_RESPONSE",
    });
  });
  await t.test("HTTP failure", async () => {
    const provider = createRealPanDocumentProvider({
      env,
      fetchImpl: async () =>
        new Response("{}", {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
    });
    await assert.rejects(
      provider.verifyPanLite({}),
      (error) => error.statusCode === 503,
    );
  });
});

test("PAN Lite mock is local-only and never invokes the network", async () => {
  const provider = createPanDocumentProvider({
    env: { APP_ENV: "development", IDTO_PROVIDER_MODE: "mock" },
    fetchImpl: async () => {
      throw new Error("network must not be used");
    },
  });
  assert.equal(provider.mode, "mock");
  assert.equal(provider.providerName, "idto_pan_lite_mock");
  const result = await provider.verifyPanLite({
    pan: "ABCDE1234F",
    name: "Synthetic Test User",
    dob: "1990-01-01",
  });
  assert.equal(result.data.pan, "ABCDE1234F");
  assert.equal(result.data.name_match, "Y");
  for (const unsafeEnv of [
    { APP_ENV: "production", IDTO_PROVIDER_MODE: "mock" },
    {
      APP_ENV: "development",
      NODE_ENV: "production",
      IDTO_PROVIDER_MODE: "mock",
    },
  ]) {
    assert.throws(() => createPanDocumentProvider({ env: unsafeEnv }), {
      code: "IDTO_MOCK_MODE_FORBIDDEN",
    });
  }
});

test("PAN verification endpoint is unavailable when live KYC is disabled", async () => {
  const server = app.listen(0);

  try {
    await new Promise((resolve) => server.once("listening", resolve));

    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/kyc/pan/verify`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          panNumber: "ABCDE1234F",
          name: "Rahul Sharma",
          dob: "1998-05-20",
          consent: true,
        }),
      },
    );

    assert.equal(response.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("PAN controller labels a mock result as unverified in the API response", async () => {
  const originalVerifyPan = panService.verifyPan;
  let response;
  let statusCode;
  panService.verifyPan = async (userId, request) => {
    assert.equal(userId, "42");
    assert.deepEqual(request, { panNumber: "ABCDE1234F", consent: true });
    return {
      status: "development_unverified",
      developmentOnly: true,
      maskedIdentifier: "XXXXXX234F",
      stepNumber: 3,
      steps_completed: 3,
    };
  };
  try {
    await new Promise((resolve, reject) => {
      const res = {
        status(code) {
          statusCode = code;
          return this;
        },
        json(body) {
          response = body;
          resolve();
          return this;
        },
      };
      panController.verifyPan(
        {
          user: { id: "42" },
          validatedPanRequest: { panNumber: "ABCDE1234F", consent: true },
        },
        res,
        reject,
      );
    });
  } finally {
    panService.verifyPan = originalVerifyPan;
  }
  assert.equal(statusCode, 200);
  assert.equal(response.data.status, "development_unverified");
  assert.equal(
    response.message,
    "Development mock PAN flow completed; this result is unverified",
  );
});
