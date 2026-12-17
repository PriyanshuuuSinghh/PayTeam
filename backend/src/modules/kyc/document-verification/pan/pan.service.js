import { requiresReviewedKyc } from "../../liveKycConfig.js";
import ApiError from "../../../../utils/ApiError.js";
import httpStatus from "../../../../utils/httpStatus.js";
import digilockerModel from "../digilocker/digilocker.model.js";
import panModel from "./pan.model.js";
import panProvider from "./pan.provider.js";
import {
  validatePanLiteResponse,
  validatePanVerificationInput,
} from "./pan.validator.js";
import { compareFullNames } from "./pan.nameMatching.js";

const PROVIDER_ERROR_MAP = Object.freeze({
  IDTO_001: [
    httpStatus.BAD_REQUEST,
    "PAN_INVALID",
    "The PAN details are invalid",
  ],
  IDTO_101: [
    httpStatus.BAD_REQUEST,
    "PAN_NUMBER_REQUIRED",
    "PAN number is required",
  ],
  IDTO_102: [
    httpStatus.BAD_REQUEST,
    "PAN_DETAILS_REQUIRED",
    "PAN name and date of birth are required",
  ],
  IDTO_004: [
    httpStatus.CONFLICT,
    "PAN_DUPLICATE_REFERENCE",
    "This PAN verification request was already processed",
  ],
  IDTO_005: [
    httpStatus.BAD_REQUEST,
    "PAN_CONSENT_REQUIRED",
    "PAN verification consent is required",
  ],
  IDTO_006: [
    httpStatus.TOO_MANY_REQUESTS,
    "PAN_RATE_LIMITED",
    "PAN verification is temporarily rate limited",
  ],
  IDTO_007: [
    httpStatus.SERVICE_UNAVAILABLE,
    "PAN_PROVIDER_CONFIGURATION_ERROR",
    "PAN verification is temporarily unavailable",
  ],
  IDTO_008: [
    httpStatus.SERVICE_UNAVAILABLE,
    "PAN_PROVIDER_BUSY",
    "PAN verification is temporarily unavailable",
  ],
  IDTO_009: [
    httpStatus.SERVICE_UNAVAILABLE,
    "PAN_PROVIDER_UNAVAILABLE",
    "PAN verification is temporarily unavailable",
  ],
  IDTO_202: [
    httpStatus.UNPROCESSABLE_ENTITY,
    "PAN_NOT_FOUND",
    "The PAN could not be verified",
  ],
});

function apiError(status, code, message) {
  return new ApiError(status, message, [], code);
}

function mapAadhaarLookupError(error) {
  const mappings = {
    INVALID_USER_ID: [
      httpStatus.UNAUTHORIZED,
      "UNAUTHORIZED",
      "Authentication required",
    ],
    KYC_CASE_NOT_FOUND: [
      httpStatus.NOT_FOUND,
      "KYC_CASE_NOT_FOUND",
      "KYC case was not initialized",
    ],
    KYC_CASE_AMBIGUOUS: [
      httpStatus.CONFLICT,
      "KYC_CASE_AMBIGUOUS",
      "KYC case cannot be resolved",
    ],
    AADHAAR_VERIFICATION_NOT_COMPLETED: [
      httpStatus.CONFLICT,
      "AADHAAR_PREREQUISITE_NOT_COMPLETED",
      "Complete Aadhaar verification before PAN verification",
    ],
    AADHAAR_VERIFICATION_AMBIGUOUS: [
      httpStatus.CONFLICT,
      "AADHAAR_VERIFICATION_UNAVAILABLE",
      "Verified Aadhaar details are unavailable",
    ],
    AADHAAR_VERIFIED_NAME_UNAVAILABLE: [
      httpStatus.CONFLICT,
      "AADHAAR_VERIFIED_NAME_UNAVAILABLE",
      "Verified Aadhaar name is unavailable",
    ],
  };
  const match = mappings[error?.code || error?.message];
  return match
    ? apiError(match[0], match[1], match[2])
    : apiError(
        httpStatus.SERVICE_UNAVAILABLE,
        "KYC_SERVICE_UNAVAILABLE",
        "KYC service is temporarily unavailable",
      );
}

function mapModelError(error) {
  const mappings = {
    USER_NOT_ACTIVE: [
      httpStatus.UNAUTHORIZED,
      "UNAUTHORIZED",
      "Authentication required",
    ],
    KYC_CASE_NOT_FOUND: [
      httpStatus.NOT_FOUND,
      "KYC_CASE_NOT_FOUND",
      "KYC case was not initialized",
    ],
    KYC_CASE_AMBIGUOUS: [
      httpStatus.CONFLICT,
      "KYC_CASE_AMBIGUOUS",
      "KYC case cannot be resolved",
    ],
    KYC_CASE_NOT_EDITABLE: [
      httpStatus.CONFLICT,
      "KYC_CASE_NOT_EDITABLE",
      "KYC case cannot be edited",
    ],
    KYC_PREREQUISITE_NOT_COMPLETED: [
      httpStatus.CONFLICT,
      "AADHAAR_PREREQUISITE_NOT_COMPLETED",
      "Complete Aadhaar verification before PAN verification",
    ],
    KYC_STEP_NOT_INITIALIZED: [
      httpStatus.CONFLICT,
      "KYC_STEP_NOT_INITIALIZED",
      "PAN verification is not initialized for this case",
    ],
    VERIFICATION_ALREADY_COMPLETED: [
      httpStatus.CONFLICT,
      "PAN_ALREADY_VERIFIED",
      "PAN verification is already completed",
    ],
    VERIFICATION_IN_PROGRESS: [
      httpStatus.CONFLICT,
      "PAN_VERIFICATION_IN_PROGRESS",
      "PAN verification is already in progress",
    ],
    AADHAAR_VERIFICATION_AMBIGUOUS: [
      httpStatus.CONFLICT,
      "AADHAAR_VERIFICATION_UNAVAILABLE",
      "Verified Aadhaar details are unavailable",
    ],
    AADHAAR_VERIFIED_NAME_CHANGED: [
      httpStatus.CONFLICT,
      "AADHAAR_VERIFIED_NAME_CHANGED",
      "Verified Aadhaar details changed; restart PAN verification",
    ],
    VERIFICATION_SESSION_NOT_FOUND: [
      httpStatus.CONFLICT,
      "PAN_VERIFICATION_NOT_ACTIVE",
      "PAN verification session is no longer active",
    ],
    VERIFICATION_SESSION_NOT_ACTIVE: [
      httpStatus.CONFLICT,
      "PAN_VERIFICATION_NOT_ACTIVE",
      "PAN verification session is no longer active",
    ],
    KYC_STEP_COMPLETION_FAILED: [
      httpStatus.CONFLICT,
      "PAN_VERIFICATION_NOT_ACTIVE",
      "PAN verification session is no longer active",
    ],
  };
  const match = mappings[error?.code || error?.message];
  return match
    ? apiError(match[0], match[1], match[2])
    : apiError(
        httpStatus.SERVICE_UNAVAILABLE,
        "KYC_SERVICE_UNAVAILABLE",
        "KYC service is temporarily unavailable",
      );
}

function mapProviderFailure(error) {
  const providerCode = error?.responseMetadata?.providerErrorCode;
  if (error?.responseMetadata?.providerMessageCode === "INSUFFICIENT_CREDITS") {
    return apiError(
      httpStatus.BAD_REQUEST,
      "PAN_PROVIDER_INSUFFICIENT_CREDITS",
      "PAN verification is temporarily unavailable",
    );
  }
  if (error?.statusCode === 401) {
    return apiError(
      httpStatus.SERVICE_UNAVAILABLE,
      "PAN_PROVIDER_CONFIGURATION_ERROR",
      "PAN verification is temporarily unavailable",
    );
  }
  const mapped = PROVIDER_ERROR_MAP[providerCode];
  if (mapped) return apiError(mapped[0], mapped[1], mapped[2]);

  if (error?.code === "IDTO_TIMEOUT") {
    return apiError(
      httpStatus.SERVICE_UNAVAILABLE,
      "PAN_PROVIDER_TIMEOUT",
      "PAN verification is temporarily unavailable",
    );
  }
  if (error?.code === "IDTO_CONFIGURATION_ERROR") {
    return apiError(
      httpStatus.SERVICE_UNAVAILABLE,
      "PAN_PROVIDER_CONFIGURATION_ERROR",
      "PAN verification is temporarily unavailable",
    );
  }
  return apiError(
    httpStatus.SERVICE_UNAVAILABLE,
    "PAN_PROVIDER_UNAVAILABLE",
    "PAN verification is temporarily unavailable",
  );
}

function mapBusinessError(errorCode) {
  const mapped = PROVIDER_ERROR_MAP[errorCode];
  return mapped
    ? apiError(mapped[0], mapped[1], mapped[2])
    : apiError(
        httpStatus.SERVICE_UNAVAILABLE,
        "PAN_PROVIDER_UNAVAILABLE",
        "PAN verification is temporarily unavailable",
      );
}

function isValidTrustedAadhaarName(name) {
  return (
    typeof name === "string" &&
    name.trim().length > 0 &&
    name.length <= 100 &&
    !/[\u0000-\u001f\u007f]/.test(name)
  );
}

function createPanService({
  aadhaarModel = digilockerModel,
  model = panModel,
  provider = panProvider,
  validateResponse = validatePanLiteResponse,
  compareNames = compareFullNames,
} = {}) {
  async function verifyPan(userId, input) {
    const { panNumber, name, dob } = validatePanVerificationInput(input);

    if (userId === undefined || userId === null || userId === "") {
      throw apiError(
        httpStatus.UNAUTHORIZED,
        "UNAUTHORIZED",
        "Authentication required",
      );
    }

    let aadhaarVerifiedName;
    try {
      aadhaarVerifiedName = await aadhaarModel.getVerifiedAadhaarName(userId);
    } catch (error) {
      throw mapAadhaarLookupError(error);
    }
    if (!isValidTrustedAadhaarName(aadhaarVerifiedName)) {
      throw apiError(
        httpStatus.CONFLICT,
        "AADHAAR_VERIFIED_NAME_UNAVAILABLE",
        "Verified Aadhaar details are unavailable",
      );
    }

    if (requiresReviewedKyc() && (provider.mode !== "idto" ||
        provider.providerName !== "idto_pan_lite" || process.env.IDTO_PROVIDER_MODE !== "idto"))
      throw apiError(503, "PAN_PROVIDER_INVALID", "PAN verification is temporarily unavailable");
    const providerName = provider.providerName || "idto_pan_lite";
    let attempt;
    if (provider.mode !== "mock") {
      try {
        attempt = await model.createPendingVerification(userId, {
          aadhaarVerifiedName,
          providerName,
        });
      } catch (error) {
        throw mapModelError(error);
      }
    }

    try {
      const response = await provider.verifyPanLite({
        pan: panNumber,
        name,
        dob,
      });

      if (
        !response ||
        typeof response !== "object" ||
        Array.isArray(response)
      ) {
        throw apiError(
          httpStatus.SERVICE_UNAVAILABLE,
          "PAN_PROVIDER_INVALID_RESPONSE",
          "PAN verification is temporarily unavailable",
        );
      }
      if (response.error_code) throw mapBusinessError(response.error_code);
      if (response.status !== "success") {
        if (
          typeof response.message === "string" &&
          response.message.trim().toLowerCase() ===
            "insufficient credits for this operation."
        ) {
          throw apiError(
            httpStatus.BAD_REQUEST,
            "PAN_PROVIDER_INSUFFICIENT_CREDITS",
            "PAN verification is temporarily unavailable",
          );
        }
        throw apiError(
          httpStatus.SERVICE_UNAVAILABLE,
          "PAN_PROVIDER_INVALID_RESPONSE",
          "PAN verification is temporarily unavailable",
        );
      }

      let verified;
      try {
        verified = validateResponse(response);
      } catch (validationError) {
        if (validationError?.message === "PAN_PROVIDER_NAME_MISMATCH") {
          throw apiError(
            httpStatus.UNPROCESSABLE_ENTITY,
            "PAN_NAME_MISMATCH",
            "The name on PAN does not match the submitted name",
          );
        }
        if (validationError?.message === "PAN_PROVIDER_DOB_MISMATCH") {
          throw apiError(
            httpStatus.UNPROCESSABLE_ENTITY,
            "PAN_DOB_MISMATCH",
            "The date of birth does not match PAN records",
          );
        }
        throw apiError(
          httpStatus.SERVICE_UNAVAILABLE,
          "PAN_PROVIDER_INVALID_RESPONSE",
          "PAN verification is temporarily unavailable",
        );
      }

      if (verified.panNumber !== panNumber || verified.dob !== dob) {
        throw apiError(
          httpStatus.SERVICE_UNAVAILABLE,
          "PAN_PROVIDER_INVALID_RESPONSE",
          "PAN verification is temporarily unavailable",
        );
      }

      if (!compareNames(aadhaarVerifiedName, verified.verifiedName)) {
        throw apiError(
          httpStatus.UNPROCESSABLE_ENTITY,
          "PAN_NAME_MISMATCH",
          "The name on PAN does not match the verified Aadhaar name",
        );
      }

      // A mock response is useful for UI and contract testing only. Never
      // create or complete a persisted KYC verification from simulated data.
      if (provider.mode === "mock") {
        return {
          status: "development_unverified",
          developmentOnly: true,
          maskedIdentifier: verified.maskedIdentifier,
          verifiedName: verified.verifiedName,
        };
      }

      let completion;
      try {
        completion = await model.completeVerification({
          ...attempt,
          userId,
          panNumber: verified.panNumber,
          maskedIdentifier: verified.maskedIdentifier,
          verifiedName: verified.verifiedName,
          aadhaarVerifiedName,
          providerName,
        });
      } catch (error) {
        throw mapModelError(error);
      }

      return {
        status: "verified",
        maskedIdentifier: verified.maskedIdentifier,
        verifiedName: verified.verifiedName,
        stepNumber: 3,
        steps_completed: completion.steps_completed,
      };
    } catch (error) {
      const failure =
        error instanceof ApiError ? error : mapProviderFailure(error);
      try {
        if (attempt) {
          await model.failVerification({
            ...attempt,
            userId,
            failureCode: failure.code,
          });
        }
      } catch (failurePersistenceError) {
        const diagnosticCode = /^[A-Z0-9_]{1,80}$/.test(
          failurePersistenceError?.code || "",
        )
          ? failurePersistenceError.code
          : "DATABASE_ERROR";
        console.error(
          "[PayTeam PAN] failed to persist sanitized attempt status",
          { code: diagnosticCode },
        );
      }
      throw failure;
    }
  }

  return Object.freeze({ verifyPan });
}

const defaultService = createPanService();

export const verifyPan = defaultService.verifyPan;
export {
  createPanService,
  isValidTrustedAadhaarName,
  mapBusinessError,
  mapModelError,
  mapProviderFailure,
};
export default { verifyPan };
