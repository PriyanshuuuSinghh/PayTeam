import authService from "./auth.service.js";
import asyncHandler from "../../utils/asyncHandler.js";
import ApiError from "../../utils/ApiError.js";
import {
  isBrowserRequest,
  requireBrowserRequest,
  startBrowserSession,
  endBrowserSession,
  refreshBrowserActivity,
} from "./browserSession.js";

const register = asyncHandler(async (req, res) => {
  const data = await authService.register(req.validatedBody);
  res.set("Cache-Control", "no-store").status(200)
    .json({ success: true, message: "OTP verification required", data });
});

const verifyRegistrationOtp = asyncHandler(async (req, res) => {
  const data = await authService.verifyRegistrationOtp(req.validatedBody);
  res.set("Cache-Control", "no-store").status(201)
    .json({ success: true, message: "Registration successful", data });
});

const resendRegistrationOtp = asyncHandler(async (req, res) => {
  const data = await authService.resendRegistrationOtp(req.validatedBody);
  res.set("Cache-Control", "no-store").status(200)
    .json({ success: true, message: "Registration OTP regenerated", data });
});

const verifyLoginOtp = asyncHandler(async (req, res) => {
  const browser = isBrowserRequest(req);
  if (browser) requireBrowserRequest(req);
  const result = await authService.verifyLoginOtp(req.validatedBody, {
    browser,
  });
  if (browser) await startBrowserSession(req, res, result);
  const data = browser ? null : result;
  res.set("Cache-Control", "no-store");
  res.status(200).json({ success: true, message: "Login successful", data });
});

export const recordActivity = asyncHandler(async (req, res) => {
  const idleExpiresAt = await refreshBrowserActivity(req);
  res
    .set("Cache-Control", "no-store")
    .json({ success: true, data: { idleExpiresAt } });
});

export const logout = asyncHandler(async (req, res) => {
  await endBrowserSession(req, res);
  res.set("Cache-Control", "no-store").status(204).end();
});

const resendLoginOtp = asyncHandler(async (req, res) => {
  const data = await authService.resendLoginOtp(req.validatedBody);
  res
    .set("Cache-Control", "no-store")
    .status(200)
    .json({ success: true, message: "Login OTP regenerated", data });
});

const login = asyncHandler(async (req, res) => {
  const data = await authService.login(req.validatedBody);
  res
    .set("Cache-Control", "no-store")
    .status(200)
    .json({ success: true, message: "OTP verification required", data });
});

const getCurrentUser = asyncHandler(async (req, res) => {
  const data = req.currentUserProfile;
  if (!req.user?.id || !data || String(data.id) !== req.user.id) {
    throw new ApiError(401, "Authentication required", "UNAUTHORIZED");
  }
  res.set("Cache-Control", "no-store");
  res.status(200).json({
    success: true,
    message: "User retrieved successfully",
    data,
    ...(req.browserSession && { session: req.browserSession }),
  });
});

const forgotPassword = asyncHandler(async (req, res) => {
  const result = await authService.forgotPassword(req.validatedBody);
  res.set("Cache-Control", "no-store").status(200).json({
    success: true,
    message: result.message,
    data: { resetToken: result.resetToken },
  });
});

const verifyRecoveryOtp = asyncHandler(async (req, res) => {
  const result = await authService.verifyRecoveryOtp(req.validatedBody);
  res.set("Cache-Control", "no-store").status(200).json({
    success: true, message: result.message, data: null,
  });
});

const resetPassword = asyncHandler(async (req, res) => {
  const result = await authService.resetPassword(req.validatedBody);
  res.set("Cache-Control", "no-store").status(200).json({
    success: true, message: result.message, data: null,
  });
});

const changePassword = asyncHandler(async (req, res) => {
  const result = await authService.changePassword(
    req.user?.id,
    req.validatedBody,
  );
  res.status(200).json({ success: true, message: result.message, data: null });
});

export {
  register,
  verifyRegistrationOtp,
  resendRegistrationOtp,
  login,
  verifyLoginOtp,
  resendLoginOtp,
  getCurrentUser,
  forgotPassword,
  verifyRecoveryOtp,
  resetPassword,
  changePassword,
};
export default {
  register,
  verifyRegistrationOtp,
  resendRegistrationOtp,
  login,
  verifyLoginOtp,
  resendLoginOtp,
  getCurrentUser,
  forgotPassword,
  verifyRecoveryOtp,
  resetPassword,
  changePassword,
};
