import { Router } from "express";
import * as controller from "./get-user.controllers.js";
import { requireAuth } from "../../../middlewares/auth.middleware.js";

const router = Router();

router.get(["/roles/descendants", "/", "/:id"], (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

router.get("/roles/descendants", requireAuth, controller.getDescendantRoles);
router.get("/", requireAuth, controller.getUsers);
router.get("/:id", requireAuth, controller.getUserById);

export { router };
export default router;
