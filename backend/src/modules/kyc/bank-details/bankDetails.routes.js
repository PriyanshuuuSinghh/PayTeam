import { Router } from "express";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import * as controller from "./bankDetails.controller.js";
import { validateBankDetails } from "./bankDetails.validator.js";

const router = Router();

router.post("/bank-details/verify", requireAuth, validateBankDetails, controller.previewBankDetails);
router.post("/bank-details/confirm", requireAuth, controller.confirmBankDetails);

router.put(
  "/bank-details",
  requireAuth,
  validateBankDetails,
  controller.saveBankDetails,
);

router.get("/bank-details", requireAuth, controller.getBankDetails);

export { router };
export default router;
