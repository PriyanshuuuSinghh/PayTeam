import { Router } from "express";
import * as controller from "./auth.controller.js";
import { requireAuth, requireCurrentUser } from "../../middlewares/auth.middleware.js";
import { rateLimit } from "../../middlewares/authRateLimit.middleware.js";
import adminAccountOtp from "./adminAccountOtp.routes.js";
import passwordRecoveryRoutes from "./password-recovery/passwordRecovery.routes.js";
import {
  validateRegister,
  validateLoginOtp,
  validateResendLoginOtp,
  validateLogin,
  validateChangePassword,
} from "./auth.validator.js";

const router = Router();
router.use("/admin-account", adminAccountOtp);

router.post("/register", rateLimit("register"), validateRegister, controller.register);
router.post("/login", rateLimit("login"), validateLogin, controller.login);
router.post("/login/verify-otp", rateLimit("loginOtp"), validateLoginOtp, controller.verifyLoginOtp);
router.post("/login/resend-otp", rateLimit("loginOtpResend"), validateResendLoginOtp, controller.resendLoginOtp);
router.use(passwordRecoveryRoutes);
router.get("/me", requireCurrentUser, controller.getCurrentUser);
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
