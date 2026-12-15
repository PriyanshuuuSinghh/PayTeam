import { createIdtoHttpClient } from "../shared/idtoHttpClient.js";

const PAN_ENDPOINTS = Object.freeze({
  panLite: "/verify/pan_lite",
});

function createRealPanDocumentProvider(options = {}) {
  const client = createIdtoHttpClient(options);
  return Object.freeze({
    mode: "idto",
    providerName: "idto_pan_lite",
    verifyPanLite: (body, clientOptions = {}) =>
      client.postJson(PAN_ENDPOINTS.panLite, body, {
        ...clientOptions,
        expectedFields: [
          "status",
          "message",
          "error_code",
          "data",
          "tranx_id",
          "timestamp",
          "billed",
        ],
      }),
  });
}

function createMockPanLiteProvider({ env = process.env } = {}) {
  if (
    !["development", "test"].includes(env.APP_ENV) ||
    env.NODE_ENV === "production"
  ) {
    const error = new Error(
      "IDTO mock mode is unavailable outside development and test",
    );
    error.code = "IDTO_MOCK_MODE_FORBIDDEN";
    throw error;
  }
  return Object.freeze({
    mode: "mock",
    providerName: "idto_pan_lite_mock",
    async verifyPanLite(body) {
      if (
        !body ||
        typeof body.pan !== "string" ||
        !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(body.pan) ||
        typeof body.name !== "string" ||
        !body.name.trim() ||
        typeof body.dob !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(body.dob)
      ) {
        const error = new Error("Invalid local PAN mock request");
        error.code = "PAN_MOCK_INVALID_REQUEST";
        throw error;
      }
      return {
        status: "success",
        message: "PAN verified successfully.",
        error_code: null,
        data: {
          verification_id: "mock-pan-verification",
          pan: body.pan,
          name: body.name,
          dob: body.dob,
          name_match: "Y",
          dob_match: "Y",
          pan_status: "E",
          status: "VALID",
        },
        tranx_id: "mock-pan-transaction",
        timestamp: new Date().toISOString(),
        chargeble: "false",
        user_consent: "true",
        billed: false,
      };
    },
  });
}

function createPanDocumentProvider(options = {}) {
  const env = options.env || process.env;
  const mode = env.IDTO_PROVIDER_MODE?.trim() || "idto";
  if (mode === "mock") return createMockPanLiteProvider({ env });
  if (mode !== "idto") {
    const error = new Error("IDTO provider mode is invalid");
    error.code = "IDTO_INVALID_PROVIDER_MODE";
    throw error;
  }
  return createRealPanDocumentProvider(options);
}

const defaultPanProvider = createPanDocumentProvider();

export {
  createMockPanLiteProvider,
  createPanDocumentProvider,
  createRealPanDocumentProvider,
  PAN_ENDPOINTS,
};
export default defaultPanProvider;
