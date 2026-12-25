import { Router } from "express";
import * as controller from "./auth.controller.js";
import {
  requireAuth,
  requireCurrentUser,
} from "../../middlewares/auth.middleware.js";
import { rateLimit } from "../../middlewares/authRateLimit.middleware.js";
import adminAccountOtp from "./adminAccountOtp.routes.js";
import customerSettings from "./customerSettings.routes.js";
import customerProfile from "./customerProfile.routes.js";
import {
  validateRegister,
  validateRegistrationOtp,
  validateResendRegistrationOtp,
  validateLoginOtp,
  validateResendLoginOtp,
  validateLogin,
  validateForgotPassword,
  validateRecoveryOtp,
  validateResetPassword,
  validateChangePassword,
} from "./auth.validator.js";

const router = Router();
router.use("/admin-account", adminAccountOtp);
router.use("/customer-settings", customerSettings);
router.use("/customer-profile", customerProfile);

router.post(
  "/register",
  rateLimit("register"),
  validateRegister,
  controller.register,
);
router.post(
  "/register/verify-otp",
  rateLimit("registrationOtp"),
  validateRegistrationOtp,
  controller.verifyRegistrationOtp,
);
router.post(
  "/register/resend-otp",
  rateLimit("registrationOtpResend"),
  validateResendRegistrationOtp,
  controller.resendRegistrationOtp,
);
router.post("/login", rateLimit("login"), validateLogin, controller.login);
router.post(
  "/login/verify-otp",
  rateLimit("loginOtp"),
  validateLoginOtp,
  controller.verifyLoginOtp,
);
router.post(
  "/login/resend-otp",
  rateLimit("loginOtpResend"),
  validateResendLoginOtp,
  controller.resendLoginOtp,
);
router.post(
  "/forgot-password",
  rateLimit("forgotPassword"),
  validateForgotPassword,
  controller.forgotPassword,
);
router.post(
  "/forgot-password/verify-otp",
  rateLimit("resetPassword"),
  validateRecoveryOtp,
  controller.verifyRecoveryOtp,
);
router.post(
  "/reset-password",
  rateLimit("resetPassword"),
  validateResetPassword,
  controller.resetPassword,
);
router.get("/me", requireCurrentUser, controller.getCurrentUser);
router.post("/activity", requireAuth, controller.recordActivity);
router.post("/logout", controller.logout);
router.post(
  "/change-password",
  requireAuth,
  rateLimit("changePassword"),
  validateChangePassword,
  controller.changePassword,
);

export { router };
export default router;
