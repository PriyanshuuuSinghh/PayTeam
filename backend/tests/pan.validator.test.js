import test from "node:test";
import assert from "node:assert/strict";
import {
  validatePanLiteResponse,
  validatePanVerificationInput,
} from "../src/modules/kyc/document-verification/pan/pan.validator.js";

const VALID_RESPONSE = {
  status: "success",
  error_code: null,
  data: {
    pan: "ABCDE1234F",
    name: "Rahul Kumar Sharma",
    dob: "1998-05-20",
    name_match: "Y",
    dob_match: "Y",
  },
};

test("validates PAN Lite response and masks the PAN", () => {
  assert.deepEqual(validatePanLiteResponse(VALID_RESPONSE), {
    panNumber: "ABCDE1234F",
    verifiedName: "Rahul Kumar Sharma",
    dob: "1998-05-20",
    maskedIdentifier: "XXXXXX234F",
  });
});

test("rejects non-success, empty data and malformed PAN Lite responses", () => {
  for (const response of [
    null,
    { status: "success", data: {} },
    { status: "failed", error_code: null, data: null },
    { ...VALID_RESPONSE, data: { ...VALID_RESPONSE.data, pan: "INVALID" } },
  ])
    assert.throws(() => validatePanLiteResponse(response));
});

test("requires provider name_match and dob_match to be exactly Y", () => {
  assert.throws(
    () =>
      validatePanLiteResponse({
        ...VALID_RESPONSE,
        data: { ...VALID_RESPONSE.data, name_match: "N" },
      }),
    { message: "PAN_PROVIDER_NAME_MISMATCH" },
  );
  assert.throws(
    () =>
      validatePanLiteResponse({
        ...VALID_RESPONSE,
        data: { ...VALID_RESPONSE.data, dob_match: "N" },
      }),
    { message: "PAN_PROVIDER_DOB_MISMATCH" },
  );
});

test("validates and normalizes PAN Lite input", () => {
  assert.deepEqual(
    validatePanVerificationInput({
      panNumber: "abcde-1234f",
      name: "  Rahul   Kumar Sharma ",
      dob: "1998-05-20",
      consent: true,
    }),
    {
      panNumber: "ABCDE1234F",
      name: "Rahul Kumar Sharma",
      dob: "1998-05-20",
      consent: true,
    },
  );
});

test("rejects malformed PAN, name, DOB, future DOB and missing consent", () => {
  const valid = {
    panNumber: "ABCDE1234F",
    name: "Rahul Sharma",
    dob: "1998-05-20",
    consent: true,
  };
  for (const input of [
    { ...valid, panNumber: " --- " },
    { ...valid, name: "Rahul123" },
    { ...valid, name: "A".repeat(101) },
    { ...valid, dob: "1998-02-30" },
    { ...valid, dob: "2999-01-01" },
    { ...valid, consent: false },
  ])
    assert.throws(() => validatePanVerificationInput(input));
});

test("rejects unexpected client identity fields", () => {
  assert.throws(
    () =>
      validatePanVerificationInput({
        panNumber: "ABCDE1234F",
        name: "Rahul Sharma",
        dob: "1998-05-20",
        consent: true,
        aadhaarName: "untrusted",
      }),
    { code: "VALIDATION_ERROR" },
  );
});
