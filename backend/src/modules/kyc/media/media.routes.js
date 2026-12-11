import { Router } from "express";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import * as controller from "./media.controller.js";
import { uploadSingleMedia } from "./mediaUpload.middleware.js";
import { validateMediaUpload } from "./media.validator.js";

export function createMediaRoutes(guard = requireAuth) {
  const router = Router();

  router.get("/media/status", guard, controller.getMediaStatus);

  router.post(
    "/media/upload",
    guard,
    uploadSingleMedia,
    validateMediaUpload,
    controller.uploadKycMedia,
  );

  router.post(
    "/media/restart",
    guard,
    controller.restartRejectedKycController,
  );
  return router;
}

const router = createMediaRoutes();
export { router };
export default router;
