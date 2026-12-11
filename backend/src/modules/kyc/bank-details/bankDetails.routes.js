import { Router } from "express";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import * as controller from "./bankDetails.controller.js";
import { validateBankDetails } from "./bankDetails.validator.js";

export function createBankDetailsRoutes(guard = requireAuth) {
  const router = Router();

  router.post("/bank-details/verify", guard, validateBankDetails, controller.previewBankDetails);
  router.post("/bank-details/confirm", guard, controller.confirmBankDetails);

  router.put(
    "/bank-details",
    guard,
    validateBankDetails,
    controller.saveBankDetails,
  );

  router.get("/bank-details", guard, controller.getBankDetails);
  return router;
}

const router = createBankDetailsRoutes();
export { router };
export default router;
