import { Router } from "express";
import { requireKycReviewConfig } from "../liveKycConfig.js";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import * as controller from "./submission.controller.js";
import { validateSubmitKyc } from "./submission.validator.js";

const router = Router();

router.post(
  "/submit",
  requireAuth,
  requireKycReviewConfig,
  validateSubmitKyc,
  controller.submitKycApplication,
);

export { router };
export default router;
