import { Router } from "express";
import * as controller from "./get-user.controllers.js";
import { requireAuth, requireActiveAdmin } from "../../../middlewares/auth.middleware.js";

const router = Router();

router.get(["/roles/descendants", "/", "/:id"], (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

router.get("/roles/descendants", requireAuth, controller.getDescendantRoles);
router.get("/", requireAuth, controller.getUsers);
// The retired /users/me alias must not be treated as a user ID.
router.get("/:id", (req, res, next) => {
  if (req.params.id.toLowerCase() === "me") return next("route");
  next();
}, requireActiveAdmin, controller.getUserById);

export { router };
export default router;
