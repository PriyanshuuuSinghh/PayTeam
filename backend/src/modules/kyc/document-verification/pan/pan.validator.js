import ApiError from "../../../../utils/ApiError.js";
import httpStatus from "../../../../utils/httpStatus.js";

const PAN_NUMBER_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const PAN_NAME_PATTERN = /^[A-Za-z][A-Za-z .\-/&]*$/;

function validatePanVerificationInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid PAN verification request",
      [],
      "VALIDATION_ERROR",
    );
  }
  if (
    Object.keys(input).some(
      (key) => !["panNumber", "name", "dob", "consent"].includes(key),
    )
  ) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid PAN verification request",
      [],
      "VALIDATION_ERROR",
    );
  }

  const panNumber =
    typeof input.panNumber === "string"
      ? input.panNumber.replace(/[\s-]/g, "").toUpperCase()
      : "";
  if (!panNumber)
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "PAN number is required",
      [],
      "PAN_NUMBER_REQUIRED",
    );
  if (!PAN_NUMBER_PATTERN.test(panNumber)) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "A valid PAN number is required",
      [],
      "PAN_NUMBER_INVALID",
    );
  }

  const name =
    typeof input.name === "string"
      ? input.name.trim().replace(/\s+/g, " ")
      : "";
  if (!name)
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Name as printed on PAN is required",
      [],
      "PAN_NAME_REQUIRED",
    );
  if (name.length > 100 || !PAN_NAME_PATTERN.test(name)) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Enter a valid name as printed on PAN",
      [],
      "PAN_NAME_INVALID",
    );
  }

  const dob = typeof input.dob === "string" ? input.dob.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Date of birth must use YYYY-MM-DD",
      [],
      "PAN_DOB_INVALID",
    );
  }
  const parsedDob = new Date(`${dob}T00:00:00.000Z`);
  const today = new Date();
  const todayUtc = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );
  if (
    Number.isNaN(parsedDob.getTime()) ||
    parsedDob.toISOString().slice(0, 10) !== dob ||
    parsedDob.getTime() > todayUtc
  ) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Enter a valid date of birth that is not in the future",
      [],
      "PAN_DOB_INVALID",
    );
  }

  if (input.consent !== true) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Explicit PAN verification consent is required",
      [],
      "PAN_CONSENT_REQUIRED",
    );
  }
  return Object.freeze({ panNumber, name, dob, consent: true });
}

function validatePanVerificationRequest(req, res, next) {
  try {
    req.validatedPanRequest = validatePanVerificationInput(req.body);
    next();
  } catch (error) {
    next(error);
  }
}

function validatePanLiteResponse(response) {
  if (
    !response ||
    typeof response !== "object" ||
    Array.isArray(response) ||
    response.status !== "success" ||
    !response.data ||
    typeof response.data !== "object" ||
    Array.isArray(response.data) ||
    Object.keys(response.data).length === 0
  ) {
    throw new Error("INVALID_PAN_PROVIDER_RESPONSE");
  }
  const data = response.data;
  if (data.name_match !== "Y") throw new Error("PAN_PROVIDER_NAME_MISMATCH");
  if (data.dob_match !== "Y") throw new Error("PAN_PROVIDER_DOB_MISMATCH");

  const panNumber = typeof data.pan === "string" ? data.pan.toUpperCase() : "";
  const verifiedName =
    typeof data.name === "string" ? data.name.trim().replace(/\s+/g, " ") : "";
  const verifiedDob = typeof data.dob === "string" ? data.dob : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(verifiedDob))
    throw new Error("INVALID_PAN_PROVIDER_RESPONSE");
  if (!PAN_NUMBER_PATTERN.test(panNumber))
    throw new Error("INVALID_PAN_PROVIDER_RESPONSE");
  if (
    !verifiedName ||
    verifiedName.length > 150 ||
    /[\u0000-\u001f\u007f]/.test(verifiedName)
  ) {
    throw new Error("PAN_VERIFIED_NAME_UNAVAILABLE");
  }
  return Object.freeze({
    panNumber,
    verifiedName,
    dob: verifiedDob,
    maskedIdentifier: `XXXXXX${panNumber.slice(-4)}`,
  });
}

export {
  validatePanLiteResponse,
  validatePanVerificationInput,
  validatePanVerificationRequest,
};
export default {
  validatePanLiteResponse,
  validatePanVerificationInput,
  validatePanVerificationRequest,
};
