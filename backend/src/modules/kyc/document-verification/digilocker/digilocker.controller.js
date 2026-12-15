import { randomUUID } from "node:crypto";
import { getAppConfig } from "../../../../config/env.js";
import asyncHandler from "../../../../utils/asyncHandler.js";
import ApiResponse from "../../../../utils/ApiResponse.js";
import ApiError from "../../../../utils/ApiError.js";
import httpStatus from "../../../../utils/httpStatus.js";
import digilockerService from "./digilocker.service.js";
import digilockerProvider from "./digilocker.provider.js";

const HTML_SUCCESS_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PayTeam verification</title><main><h1>Verification completed</h1><p>Return to your PayTeam application and check the verification status. You may close this tab.</p></main></html>`;

// Only a server-configured, allowlisted frontend origin may receive the browser.
function getKycReturnUrl(env = process.env, failed = false) {
  try {
    const development = getAppConfig(env).environment === "development";
    const allowed = (env.CORS_ORIGINS || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const origin =
      env.DIGILOCKER_RETURN_ORIGIN?.trim() ||
      (allowed.length === 1 ? allowed[0] : "");
    const url = new URL(origin);
    const local =
      development &&
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      !allowed.includes(origin) ||
      origin !== url.origin ||
      url.username ||
      url.password ||
      (url.protocol !== "https:" && !local)
    ) {
      throw new Error("Invalid frontend origin");
    }
    const target = new URL("/kyc", url.origin);
    if (failed) target.searchParams.set("aadhaar", "failed");
    else target.searchParams.set("review", "aadhaar");
    return target.href;
  } catch {
    throw new ApiError(
      503,
      "DigiLocker return URL is not configured",
      [],
      "SERVICE_UNAVAILABLE",
    );
  }
}

function isBrowserCallback(req) {
  return Boolean(req.headers.accept?.includes("text/html"));
}

const callback = asyncHandler(async (req, res) => {
  const correlationId = randomUUID();
  res.set("X-Correlation-ID", correlationId);
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  const isHtml = isBrowserCallback(req);
  // Validate the browser return destination before consuming one-time state.
  const returnUrl = isHtml ? getKycReturnUrl() : null;
  const data = await digilockerService.completeCallback(req.validatedCallback, {
    correlationId,
  });
  if (isHtml) {
    if (data.verificationStatus !== "verified") {
      return res.redirect(303, getKycReturnUrl(process.env, true));
    }
    if (data.verificationType === "aadhaar")
      return res.redirect(303, returnUrl);
    return res.status(httpStatus.OK).send(HTML_SUCCESS_PAGE);
  }
  return res
    .status(httpStatus.OK)
    .json(
      new ApiResponse(
        httpStatus.OK,
        {
          verificationType: data.verificationType,
          verificationStatus: data.verificationStatus,
          stepNumber: data.stepNumber,
          steps_completed: data.steps_completed,
        },
        "DigiLocker verification completed",
      ),
    );
});

// Browser failures return to KYC without exposing provider errors or callback parameters.
// API clients still receive the original error from the normal error middleware.
function callbackError(error, req, res, next) {
  if (!isBrowserCallback(req) || res.headersSent) return next(error);
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  try {
    return res.redirect(303, getKycReturnUrl(process.env, true));
  } catch {
    return next(error);
  }
}

const mockAuthorize = asyncHandler(async (req, res) => {
  const queryKeys = Object.keys(req.query || {});
  if (
    digilockerProvider.mode !== "mock" ||
    queryKeys.length !== 2 ||
    !queryKeys.includes("state") ||
    !queryKeys.includes("document")
  ) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid local mock authorization request",
      [],
      "INVALID_MOCK_AUTHORIZATION",
    );
  }

  let callbackParameters;
  try {
    callbackParameters = digilockerProvider.getMockCallbackParameters(
      req.query,
    );
  } catch {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid local mock authorization request",
      [],
      "INVALID_MOCK_AUTHORIZATION",
    );
  }

  const target = new URL("/api/kyc/digilocker/callback", "http://localhost");
  for (const [key, value] of Object.entries(callbackParameters)) {
    target.searchParams.set(key, value);
  }
  return res.redirect(303, `${target.pathname}${target.search}`);
});

export { callback, callbackError, mockAuthorize, getKycReturnUrl };
export default { callback, callbackError, mockAuthorize };
