import { Router } from "express";
import { requireAuth } from "../../../../middlewares/auth.middleware.js";
import { validateConsentRequest } from "../digilocker/digilocker.validator.js";
import aadhaarController from "./aadhaar.controller.js";

export function createAadhaarRoutes(guard = requireAuth) {
  const router = Router();

  router.post(
    "/digilocker/aadhaar/initiate",
    guard,
    validateConsentRequest,
    aadhaarController.initiateVerification,
  );

  router.get(
    "/digilocker/aadhaar/status/",
    guard,
    aadhaarController.getVerificationStatus,
  );
  return router;
}

const router = createAadhaarRoutes();
export { router };
export default router;
