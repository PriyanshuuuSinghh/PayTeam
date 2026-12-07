
import { Router } from "express";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import { validateUpdateUser } from "./update-user.validator.js";
import { updateUser, setUserAccountStatus } from "./update-user.controller.js";

const router = Router();

router.patch("/:id/status", requireAuth, setUserAccountStatus);

router.patch(
  "/:id",
  requireAuth,
  validateUpdateUser,
  updateUser,
);

export { router };
export default router;
