import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import {
  encryptPayload,
  decryptPayload,
} from "../src/modules/payments/payout/v3/nixasoftCrypto.js";

import { createNixasoftClient } from "../src/modules/payments/payout/v3/nixasoftClient.js";

const key = randomBytes(32).toString("base64");

const env = {
  NIXASOFT_DMT_V3_ENABLED: "true",
  NIXASOFT_DMT_V3_API_TOKEN: "test-token",
  NIXASOFT_DMT_V3_ENCRYPTION_KEY: key,
  NIXASOFT_DMT_V3_TIMEOUT_MS: "15000",
};

test("Encryption and decryption work", () => {
  const payload = { beneCode: "TEST001" };

  const encrypted = encryptPayload(payload, key);

  assert.deepEqual(decryptPayload(encrypted, key), payload);
});

test("Wrong encryption key is rejected", () => {
  const encrypted = encryptPayload({ amount: 500 }, key);
  const wrongKey = randomBytes(32).toString("base64");

  assert.throws(() => decryptPayload(encrypted, wrongKey));
});

test("Tampered encrypted data is rejected", () => {
  const encrypted = encryptPayload({ amount: 500 }, key);
  const data = Buffer.from(encrypted, "base64");

  data[data.length - 1] ^= 1;

  assert.throws(() => decryptPayload(data.toString("base64"), key));
});

const operations = [
  ["registerBeneficiary", "/beneficiary/register"],
  ["enquireBeneficiary", "/beneficiary/enquiry"],
  ["initiatePayout", "/payout/initiate"],
];

for (const [method, endpoint] of operations) {
  test(`${method} sends an encrypted request`, async () => {
    const payload = { beneCode: "TEST001" };

    const mockResult = {
      statuscode: "TXN",
      message: "Mock response",
    };

    const client = createNixasoftClient({
      env,

      fetchImpl: async (url, options) => {
        assert.equal(
          url,
          `https://api.nixasoft.in/api/v3/service/payout${endpoint}`,
        );

        assert.equal(options.method, "POST");
        assert.equal(options.headers.apiToken, "test-token");

        const body = JSON.parse(options.body);

        assert.deepEqual(decryptPayload(body.encryptedData, key), payload);

        return {
          ok: true,
          status: 200,
          json: async () => ({
            encryptedData: encryptPayload(mockResult, key),
          }),
        };
      },
    });

    const response = await client[method](payload);

    assert.equal(response.httpStatus, 200);
    assert.deepEqual(response.result, mockResult);
  });
}

test("Disabled client cannot contact provider", async () => {
  const client = createNixasoftClient({
    env: {
      ...env,
      NIXASOFT_DMT_V3_ENABLED: "false",
    },
    fetchImpl: async () => {
      assert.fail("Provider must not be called");
    },
  });

  await assert.rejects(client.initiatePayout({ amount: 500 }), /disabled/);
});

test("Network failure produces unknown outcome", async () => {
  const client = createNixasoftClient({
    env,
    fetchImpl: async () => {
      throw new Error("Network failure");
    },
  });

  await assert.rejects(
    client.initiatePayout({ amount: 500 }),
    /outcome unknown/,
  );
});
