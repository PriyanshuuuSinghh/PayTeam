import asyncHandler from "../../../utils/asyncHandler.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import httpStatus from "../../../utils/httpStatus.js";
import statusService from "./status.service.js";
import { getKycConsent } from "../liveKycConfig.js";

const getKycStatus = asyncHandler(async (req, res) => {
  const userId = req.user?.id;
  if (!userId) {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Authentication required",
      [],
      "UNAUTHORIZED",
    );
  }

  // Opt in only for the wizard. Existing status clients retain their response.
  const includeSubmission = req.query?.includeSubmission === "true";
  if (includeSubmission) res.set("Cache-Control", "no-store");
  const data = includeSubmission
    ? await statusService.getKycStatus(userId, { includeSubmission: true })
    : await statusService.getKycStatus(userId);
  return res
    .status(httpStatus.OK)
    .json(
      new ApiResponse(
        httpStatus.OK,
        includeSubmission ? { ...data, consent: getKycConsent() } : data,
        "KYC status retrieved successfully",
      ),
    );
});

const getVerifiedAadhaarDetails = asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  const userId = req.user?.id;
  if (!userId)
    throw new ApiError(401, "Authentication required", [], "UNAUTHORIZED");
  const data = await statusService.getVerifiedAadhaarDetails(userId);
  return res
    .status(httpStatus.OK)
    .json(
      new ApiResponse(
        httpStatus.OK,
        data,
        "Verified Aadhaar details retrieved",
      ),
    );
});

export { getKycStatus, getVerifiedAadhaarDetails };
export default { getKycStatus, getVerifiedAadhaarDetails };
