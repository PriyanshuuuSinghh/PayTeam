import { Router } from "express";
import { requireAuth } from "../../../../middlewares/auth.middleware.js";
import panController from "./pan.controller.js";
import { validatePanVerificationRequest } from "./pan.validator.js";

export function createPanRoutes(guard = requireAuth) {
  const router = Router();

  router.post(
    "/pan/verify",
    guard,
    validatePanVerificationRequest,
    panController.verifyPan,
  );
  return router;
}

const router = createPanRoutes();
export { router };
export default router;
