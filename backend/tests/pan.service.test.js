import test from "node:test";
import assert from "node:assert/strict";
import { createPanService } from "../src/modules/kyc/document-verification/pan/pan.service.js";
import { createPanDocumentProvider } from "../src/modules/kyc/document-verification/pan/pan.provider.js";

const request = {
  panNumber: "ABCDE1234F",
  name: "Rahul Kumar Sharma",
  dob: "1990-01-01",
  consent: true,
};
const validResponse = {
  status: "success",
  error_code: null,
  data: {
    pan: "ABCDE1234F",
    name: "SHARMA, Rahul Kumar",
    dob: "1990-01-01",
    name_match: "Y",
    dob_match: "Y",
  },
};

function createService({
  response = validResponse,
  providerError,
  aadhaarError,
  aadhaarName = "Rahul Kumar Sharma",
  failPersistenceError,
  compareNames,
  providerMode = "idto",
} = {}) {
  const calls = { provider: [], create: [], complete: [], fail: [] };
  const service = createPanService({
    aadhaarModel: {
      async getVerifiedAadhaarName(userId) {
        calls.aadhaarUserId = userId;
        if (aadhaarError) throw aadhaarError;
        return aadhaarName;
      },
    },
    provider: {
      mode: providerMode,
      providerName:
        providerMode === "mock" ? "idto_pan_lite_mock" : "idto_pan_lite",
      async verifyPanLite(body) {
        calls.provider.push(body);
        if (providerError) throw providerError;
        return typeof response === "function" ? response(body) : response;
      },
    },
    model: {
      async createPendingVerification(userId, options) {
        calls.create.push({ userId, options });
        return { userId: String(userId), caseId: "9", verificationId: "11" };
      },
      async completeVerification(data) {
        calls.complete.push(data);
        return { stepNumber: 3, steps_completed: 3 };
      },
      async failVerification(data) {
        calls.fail.push(data);
        if (failPersistenceError) throw failPersistenceError;
      },
    },
    compareNames: compareNames || undefined,
  });
  return { service, calls };
}

test("PAN Lite sends user-entered PAN/name/DOB and completes only after both provider flags and Aadhaar name match", async () => {
  const { service, calls } = createService();
  const result = await service.verifyPan(42, request);
  assert.equal(calls.aadhaarUserId, 42);
  assert.deepEqual(calls.provider, [
    { pan: "ABCDE1234F", name: "Rahul Kumar Sharma", dob: "1990-01-01" },
  ]);
  assert.equal(calls.complete.length, 1);
  assert.equal(calls.complete[0].aadhaarVerifiedName, "Rahul Kumar Sharma");
  assert.equal(calls.complete[0].providerName, "idto_pan_lite");
  assert.equal(result.status, "verified");
  assert.equal(result.maskedIdentifier, "XXXXXX234F");
  assert.equal(Object.hasOwn(result, "panNumber"), false);
  assert.equal(calls.fail.length, 0);
});

test("rejects Aadhaar/PAN name mismatch without completing Step 3", async () => {
  const { service, calls } = createService({
    response: {
      ...validResponse,
      data: { ...validResponse.data, name: "Different Person" },
    },
  });
  await assert.rejects(service.verifyPan(42, request), {
    code: "PAN_NAME_MISMATCH",
    statusCode: 422,
  });
  assert.equal(calls.complete.length, 0);
  assert.equal(calls.fail[0].failureCode, "PAN_NAME_MISMATCH");
});

test("rejects provider name_match and dob_match mismatches without completing Step 3", async (t) => {
  for (const [field, value, code] of [
    ["name_match", "N", "PAN_NAME_MISMATCH"],
    ["dob_match", "N", "PAN_DOB_MISMATCH"],
  ]) {
    await t.test(field, async () => {
      const { service, calls } = createService({
        response: {
          ...validResponse,
          data: { ...validResponse.data, [field]: value },
        },
      });
      await assert.rejects(service.verifyPan(42, request), {
        code,
        statusCode: 422,
      });
      assert.equal(calls.complete.length, 0);
      assert.equal(calls.fail[0].failureCode, code);
    });
  }
});

test("maps PAN not found, insufficient credits and documented provider error codes", async (t) => {
  const cases = [
    [
      { status: "failed", error_code: "IDTO_202", data: null },
      422,
      "PAN_NOT_FOUND",
    ],
    [
      {
        status: "failed",
        error_code: null,
        message: "Insufficient credits for this operation.",
        data: null,
      },
      400,
      "PAN_PROVIDER_INSUFFICIENT_CREDITS",
    ],
    [
      { status: "failed", error_code: "IDTO_101", data: null },
      400,
      "PAN_NUMBER_REQUIRED",
    ],
    [
      { status: "failed", error_code: "IDTO_102", data: null },
      400,
      "PAN_DETAILS_REQUIRED",
    ],
    [
      { status: "failed", error_code: "IDTO_001", data: null },
      400,
      "PAN_INVALID",
    ],
    [
      { status: "failed", error_code: "IDTO_006", data: null },
      429,
      "PAN_RATE_LIMITED",
    ],
    [
      { status: "failed", error_code: "IDTO_007", data: null },
      503,
      "PAN_PROVIDER_CONFIGURATION_ERROR",
    ],
    [
      { status: "failed", error_code: "IDTO_008", data: null },
      503,
      "PAN_PROVIDER_BUSY",
    ],
  ];
  for (const [response, statusCode, code] of cases) {
    await t.test(code, async () => {
      const { service, calls } = createService({ response });
      await assert.rejects(service.verifyPan(42, request), {
        code,
        statusCode,
      });
      assert.equal(calls.complete.length, 0);
      assert.equal(calls.fail[0].failureCode, code);
    });
  }
});

test("maps provider rate limits, timeout and credentials failure safely", async (t) => {
  const cases = [
    [
      {
        code: "IDTO_HTTP_ERROR",
        responseMetadata: { providerErrorCode: "IDTO_006" },
      },
      "PAN_RATE_LIMITED",
      429,
    ],
    [{ code: "IDTO_TIMEOUT" }, "PAN_PROVIDER_TIMEOUT", 503],
    [
      { code: "IDTO_HTTP_ERROR", statusCode: 401 },
      "PAN_PROVIDER_CONFIGURATION_ERROR",
      503,
    ],
  ];
  for (const [providerError, code, statusCode] of cases) {
    await t.test(code, async () => {
      const { service, calls } = createService({ providerError });
      await assert.rejects(service.verifyPan(42, request), {
        code,
        statusCode,
      });
      assert.equal(calls.complete.length, 0);
    });
  }
});

test("requires persisted Aadhaar identity and rejects client-supplied identity fields", async () => {
  const missing = createService({
    aadhaarError: new Error("AADHAAR_VERIFICATION_NOT_COMPLETED"),
  });
  await assert.rejects(missing.service.verifyPan(42, request), {
    code: "AADHAAR_PREREQUISITE_NOT_COMPLETED",
  });
  assert.equal(missing.calls.create.length, 0);
  assert.equal(missing.calls.provider.length, 0);

  const normal = createService();
  await assert.rejects(
    normal.service.verifyPan(42, { ...request, aadhaarName: "untrusted" }),
    { code: "VALIDATION_ERROR" },
  );
  assert.equal(normal.calls.provider.length, 0);
});

test("rejects empty or unreadable provider data without completing Step 3", async (t) => {
  for (const response of [
    { status: "success", error_code: null, data: {} },
    { status: "success", error_code: null, data: null },
    {
      status: "success",
      error_code: null,
      data: { ...validResponse.data, name: "" },
    },
  ]) {
    await t.test(JSON.stringify(response.data), async () => {
      const { service, calls } = createService({ response });
      await assert.rejects(service.verifyPan(42, request), {
        code: "PAN_PROVIDER_INVALID_RESPONSE",
      });
      assert.equal(calls.complete.length, 0);
    });
  }
});

test("supports token-order and punctuation-insensitive Aadhaar/PAN name matching", async () => {
  const { service, calls } = createService({
    response: {
      ...validResponse,
      data: { ...validResponse.data, name: "SHARMA, RAHUL KUMAR" },
    },
  });
  const result = await service.verifyPan(42, request);
  assert.equal(result.status, "verified");
  assert.equal(calls.complete.length, 1);
});

test("mock verification never creates or completes a persisted KYC attempt", async () => {
  const { service, calls } = createService({ providerMode: "mock" });
  const result = await service.verifyPan(42, request);
  assert.equal(result.status, "development_unverified");
  assert.equal(result.developmentOnly, true);
  assert.equal(result.stepNumber, undefined);
  assert.equal(result.steps_completed, undefined);
  assert.equal(calls.create.length, 0);
  assert.equal(calls.complete.length, 0);
  assert.equal(calls.fail.length, 0);
});

test("never logs or returns raw PAN when provider and failure persistence fail", async () => {
  const rawPan = "ABCDE1234F";
  const { service, calls } = createService({
    providerError: new Error(`sensitive provider detail ${rawPan}`),
    failPersistenceError: new Error(`database detail ${rawPan}`),
  });
  const originalError = console.error;
  const logOutput = [];
  console.error = (...values) => logOutput.push(values.join(" "));
  try {
    await assert.rejects(service.verifyPan(42, request), (error) => {
      assert.equal(error.message.includes(rawPan), false);
      return true;
    });
  } finally {
    console.error = originalError;
  }
  assert.equal(JSON.stringify(logOutput).includes(rawPan), false);
  assert.equal(JSON.stringify(calls.fail).includes(rawPan), false);
  assert.equal(calls.complete.length, 0);
});

test("PAN Lite development mock never invokes network client", async () => {
  const provider = createPanDocumentProvider({
    env: { APP_ENV: "development", IDTO_PROVIDER_MODE: "mock" },
    fetchImpl: async () => {
      throw new Error("network must not be used");
    },
  });
  const result = await provider.verifyPanLite({
    pan: "ABCDE1234F",
    name: "Synthetic Person",
    dob: "1990-01-01",
  });
  assert.equal(result.data.name_match, "Y");
});
