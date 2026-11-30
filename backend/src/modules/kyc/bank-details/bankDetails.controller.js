import bankDetailsService from "./bankDetails.service.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import ApiError from "../../../utils/ApiError.js";
import httpStatus from "../../../utils/httpStatus.js";

const saveBankDetails = asyncHandler(async (req, res) => {
  const userId = req.user?.id;

  if (!userId) {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Authentication required",
      [],
      "UNAUTHORIZED",
    );
  }

  const data = await bankDetailsService.saveBankDetails(
    userId,
    req.validatedBody,
  );

  return res
    .status(httpStatus.OK)
    .json(
      new ApiResponse(httpStatus.OK, data, "Bank details saved successfully"),
    );
});

const getBankDetails = asyncHandler(async (req, res) => {
  const userId = req.user?.id;

  if (!userId) {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Authentication required",
      [],
      "UNAUTHORIZED",
    );
  }

  const data = await bankDetailsService.getBankDetails(userId);

  return res
    .status(httpStatus.OK)
    .json(
      new ApiResponse(
        httpStatus.OK,
        data,
        "Bank details retrieved successfully",
      ),
    );
});

const previewBankDetails = asyncHandler(async (req, res) => {
  const userId = req.user?.id;
  if (!userId) throw new ApiError(401, "Authentication required", [], "UNAUTHORIZED");
  const data = await bankDetailsService.previewBankDetails(userId, req.validatedBody);
  return res.set("Cache-Control", "no-store").status(httpStatus.OK)
    .json(new ApiResponse(httpStatus.OK, data, "Bank account verified; confirm before saving"));
});

const confirmBankDetails = asyncHandler(async (req, res) => {
  const userId = req.user?.id;
  if (!userId) throw new ApiError(401, "Authentication required", [], "UNAUTHORIZED");
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 ||
      typeof body.previewToken !== "string" || !/^[A-Za-z0-9_-]{40,4096}$/.test(body.previewToken)) {
    throw new ApiError(400, "Verify your bank account before confirming", [], "BANK_PREVIEW_INVALID");
  }
  const data = await bankDetailsService.confirmBankDetails(userId, body.previewToken);
  return res.set("Cache-Control", "no-store").status(httpStatus.OK)
    .json(new ApiResponse(httpStatus.OK, data, "Bank details confirmed and saved"));
});

export { previewBankDetails, confirmBankDetails, saveBankDetails, getBankDetails };

export default {
  previewBankDetails,
  confirmBankDetails,
  saveBankDetails,
  getBankDetails,
};
