import ApiError from "../../../utils/ApiError.js";
import httpStatus from "../../../utils/httpStatus.js";
import statusModel from "./status.model.js";
import logKycReadFailure from "../../../utils/logKycReadFailure.js";
import { buildSubmissionStatus } from "../submission/submission.service.js";

import { decryptIdentityPayload } from "../document-verification/shared/identityData.crypto.js";

function serviceUnavailable() {
  return new ApiError(
    httpStatus.SERVICE_UNAVAILABLE,
    "KYC service is temporarily unavailable",
    [],
    "SERVICE_UNAVAILABLE",
  );
}

async function getKycStatus(userId, { includeSubmission = false } = {}) {
  let progress;

  try {
    // Both response modes share the same owner-scoped case and step snapshot.
    progress = await statusModel.findCaseProgressByUserId(userId);
  } catch (error) {
    logKycReadFailure("kyc.case_lookup", error);
    throw serviceUnavailable();
  }

  const { cases, steps } = progress;
  if (!progress.active) {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Invalid or inactive user",
      [],
      "UNAUTHORIZED",
    );
  }

  if (cases.length === 0) {
    return {
      hasCase: false,
      status: null,
      currentStep: null,
      completedSteps: [],
      currentStepDetails: null,
      ...(includeSubmission ? { submission: null } : {}),
    };
  }

  if (cases.length > 1) {
    throw new ApiError(
      httpStatus.CONFLICT,
      "Multiple KYC cases exist for this user",
      [],
      "KYC_CASE_AMBIGUOUS",
    );
  }

  const kycCase = cases[0];

  const completedSteps = steps
    .filter((step) => step.status === "completed")
    .map((step) => Number(step.step_number));

  const currentStepRow =
    steps.find((step) => step.status !== "completed") || null;

  // Aadhaar completion is preserved across KYC rejection/restart. Only read
  // its display data after Step 2 has actually been completed.
  let aadhaar = null;
  if (completedSteps.includes(2)) {
    let records;
    try {
      records = await statusModel.findVerifiedAadhaarByCaseId(kycCase.id);
    } catch (error) {
      logKycReadFailure("kyc.aadhaar_display_lookup", error);
      throw serviceUnavailable();
    }

    if (records.length > 1) {
      throw new ApiError(
        httpStatus.CONFLICT,
        "Multiple verified Aadhaar records exist for this KYC case",
        [],
        "AADHAAR_VERIFICATION_AMBIGUOUS",
      );
    }

    const record = records[0];
    // AquaPay persists masked values such as XXXXXX1234. Fail closed if a
    // record unexpectedly contains a full number or any unknown format.
    const match =
      typeof record?.masked_identifier === "string"
        ? /^[xX*]{4,8}(\d{4})$/.exec(record.masked_identifier)
        : null;

    if (match) {
      aadhaar = {
        maskedIdentifier: `•••• •••• ${match[1]}`,
        verifiedName:
          typeof record.verified_name === "string" &&
          record.verified_name.trim().length <= 100
            ? record.verified_name.trim() || null
            : null,
      };
    }
  }

  // Restore only a verified PAN's final four characters. Never return a
  // complete PAN or infer verification from a cached browser value.
  let pan = null;
  if (completedSteps.includes(3)) {
    let records;
    try {
      records = await statusModel.findVerifiedPanByCaseId(kycCase.id);
    } catch (error) {
      logKycReadFailure("kyc.pan_display_lookup", error);
      throw serviceUnavailable();
    }

    if (records.length > 1) {
      throw new ApiError(
        httpStatus.CONFLICT,
        "Multiple verified PAN records exist for this KYC case",
        [],
        "PAN_VERIFICATION_AMBIGUOUS",
      );
    }

    const record = records[0];
    const match =
      typeof record?.masked_identifier === "string"
        ? /^[xX*]{6}([0-9]{3}[A-Z])$/.exec(record.masked_identifier)
        : null;

    if (match) {
      pan = {
        maskedIdentifier: `XXXXXX${match[1]}`,
        verifiedName:
          typeof record.verified_name === "string" &&
          record.verified_name.trim().length <= 100
            ? record.verified_name.trim() || null
            : null,
      };
    }
  }

  return {
    hasCase: true,
    status: kycCase.status,
    ...(aadhaar ? { aadhaar } : {}),
    ...(pan ? { pan } : {}),
    ...(includeSubmission
      ? { submission: buildSubmissionStatus(kycCase, steps) }
      : {}),
    currentStep: currentStepRow ? Number(currentStepRow.step_number) : null,
    completedSteps,
    currentStepDetails: currentStepRow
      ? {
          stepNumber: Number(currentStepRow.step_number),
          status: currentStepRow.status,
          completedAt: currentStepRow.completed_at || null,
        }
      : null,
  };
}

function aadhaarDetailsUnavailable() {
  return new ApiError(
    404,
    "Verified Aadhaar details are not available",
    [],
    "AADHAAR_DETAILS_NOT_AVAILABLE",
  );
}

async function getVerifiedAadhaarDetails(userId) {
  if (!userId)
    throw new ApiError(401, "Authentication required", [], "UNAUTHORIZED");
  let cases;
  try {
    cases = await statusModel.findCasesByUserId(userId);
  } catch (error) {
    logKycReadFailure("kyc.aadhaar_details_case", error);
    throw serviceUnavailable();
  }
  if (!cases.length) throw aadhaarDetailsUnavailable();
  if (cases.length !== 1)
    throw new ApiError(
      409,
      "Multiple KYC cases exist for this user",
      [],
      "KYC_CASE_AMBIGUOUS",
    );
  let records;
  try {
    records = await statusModel.findVerifiedAadhaarDetails(userId, cases[0].id);
  } catch (error) {
    logKycReadFailure("kyc.aadhaar_details_lookup", error);
    throw serviceUnavailable();
  }
  if (!records.length) throw aadhaarDetailsUnavailable();
  if (records.length !== 1)
    throw new ApiError(
      409,
      "Multiple verified Aadhaar records exist for this KYC case",
      [],
      "AADHAAR_VERIFICATION_AMBIGUOUS",
    );
  const record = records[0];
  if (!record.payload_ciphertext) throw aadhaarDetailsUnavailable();
  try {
    const mask =
      typeof record.masked_identifier === "string" &&
      /^[xX*]{4,8}(\d{4})$/.exec(record.masked_identifier);
    const name =
      typeof record.verified_name === "string"
        ? record.verified_name.trim()
        : "";
    if (
      !mask ||
      !name ||
      name.length > 100 ||
      /[\u0000-\u001f\u007f]/.test(name) ||
      String(record.case_id) !== String(cases[0].id) ||
      !record.verification_id
    ) {
      throw new Error("Invalid verified Aadhaar projection");
    }
    const payload = decryptIdentityPayload(
      "aadhaar",
      {
        ciphertext: record.payload_ciphertext,
        iv: record.payload_iv,
        authenticationTag: record.payload_authentication_tag,
        keyVersion: record.encryption_key_version,
      },
      {
        userId,
        caseId: record.case_id,
        verificationId: record.verification_id,
      },
    );
    const identifier = payload.aadhaarMaskedIdentifier || payload.aadhaarNumber;
    if (identifier.slice(-4) !== mask[1])
      throw new Error("Aadhaar identity mismatch");
    // Only format validated provider fields; never invent missing street data.
    const address = payload.address
      .map((entry) =>
        [
          ...new Set(
            [
              entry.house,
              entry.line1,
              entry.line2,
              entry.landmark,
              entry.locality,
              entry.vtc,
              entry.district,
              entry.state,
              entry.pin,
              entry.country,
            ]
              .filter((value) => typeof value === "string" && value.trim())
              .map((value) => value.trim()),
          ),
        ].join(", "),
      )
      .join("; ");
    return {
      verifiedName: name,
      maskedIdentifier: `•••• •••• ${mask[1]}`,
      dateOfBirth: payload.dateOfBirth,
      address,
    };
  } catch (error) {
    logKycReadFailure("kyc.aadhaar_details_decrypt", error);
    throw serviceUnavailable();
  }
}

const statusService = { getKycStatus, getVerifiedAadhaarDetails };

export { getKycStatus, getVerifiedAadhaarDetails };
export default statusService;
