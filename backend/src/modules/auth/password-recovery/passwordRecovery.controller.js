import { isDevelopmentEnvironment } from "../../../config/env.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import passwordRecoveryService from "./passwordRecovery.service.js";

const forgotPassword = asyncHandler(async (req, res) => {
  const result = await passwordRecoveryService.forgotPassword(req.validatedBody);
  const data = isDevelopmentEnvironment() && result.developmentResetToken
    ? { resetToken: result.developmentResetToken }
    : null;
  res.status(200).json({ success: true, message: result.message, data });
});

const resetPassword = asyncHandler(async (req, res) => {
  const result = await passwordRecoveryService.resetPassword(req.validatedBody);
  res.status(200).json({ success: true, message: result.message, data: null });
});

export { forgotPassword, resetPassword };
