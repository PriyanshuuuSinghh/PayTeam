
import { encryptPayload, decryptPayload } from "./nixasoftCrypto.js";

const BASE_URL = "https://api.nixasoft.in";
const API_PREFIX = "/api/v3/service/payout";

export function createNixasoftClient({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const enabled = env.NIXASOFT_DMT_V3_ENABLED === "true";
  const baseUrl = env.NIXASOFT_DMT_V3_BASE_URL || BASE_URL;
  const apiToken = env.NIXASOFT_DMT_V3_API_TOKEN;
  const encryptionKey = env.NIXASOFT_DMT_V3_ENCRYPTION_KEY;
  const timeout = Number(env.NIXASOFT_DMT_V3_TIMEOUT_MS || 15000);

  function assertConfigured() {
    if (!enabled) {
      throw new Error("NixaSoft DMT V3 is disabled");
    }

    if (!apiToken || !encryptionKey) {
      throw new Error("NixaSoft credentials are missing");
    }

    if (baseUrl !== BASE_URL) {
      throw new Error("Invalid NixaSoft base URL");
    }

    if (
      !Number.isSafeInteger(timeout) ||
      timeout < 1 ||
      timeout > 120000
    ) {
      throw new Error("Invalid NixaSoft timeout");
    }

    const decodedKey = Buffer.from(encryptionKey, "base64");

    if (
      decodedKey.length !== 32 ||
      decodedKey.toString("base64") !== encryptionKey
    ) {
      throw new Error("Invalid NixaSoft encryption key");
    }

    if (typeof fetchImpl !== "function") {
      throw new Error("NixaSoft HTTP client unavailable");
    }
  }

  async function request(endpoint, payload) {
    assertConfigured();

    const encryptedData = encryptPayload(
      payload,
      encryptionKey,
    );

    let response;
    let body;

    try {
      response = await fetchImpl(
        `${baseUrl}${API_PREFIX}${endpoint}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apiToken,
          },
          body: JSON.stringify({ encryptedData }),
          signal: AbortSignal.timeout(timeout),
          redirect: "error",
        },
      );

      body = await response.json();
    } catch {
      throw new Error(
        "NixaSoft response unavailable; outcome unknown",
      );
    }

    let result;

    try {
      result = decryptPayload(
        body.encryptedData,
        encryptionKey,
      );
    } catch {
      throw new Error(
        "Invalid NixaSoft response; outcome unknown",
      );
    }

    if (!result || typeof result.statuscode !== "string") {
      throw new Error(
        "Invalid NixaSoft response; outcome unknown",
      );
    }

    return {
      httpStatus: response.status,
      httpOk: response.ok,
      result,
    };
  }

  return {
    assertConfigured,

    registerBeneficiary(payload) {
      return request("/beneficiary/register", payload);
    },

    enquireBeneficiary(payload) {
      return request("/beneficiary/enquiry", payload);
    },

    initiatePayout(payload) {
      return request("/payout/initiate", payload);
    },
  };
}
