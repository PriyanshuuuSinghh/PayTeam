import { Router } from "express";
import { rateLimit } from "../../../middlewares/authRateLimit.middleware.js";
import { validateForgotPassword, validateResetPassword } from "./passwordRecovery.validator.js";
import * as controller from "./passwordRecovery.controller.js";

const router = Router();

router.post(
  "/forgot-password",
  rateLimit("forgotPassword"),
  validateForgotPassword,
  controller.forgotPassword
);
router.post(
  "/reset-password",
  rateLimit("resetPassword"),
  validateResetPassword,
  controller.resetPassword
);

export default router;
