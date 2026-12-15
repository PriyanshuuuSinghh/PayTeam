import { Router } from "express";
import getUserRoutes from "./get-user/get-user.routes.js";
import updateUserRoutes from "./update-user/update-user.routes.js";
import resetPasswordRoutes from "./reset-password/reset-password.routes.js";

const router = Router();

router.use("/", resetPasswordRoutes);
router.use("/", getUserRoutes);
router.use("/", updateUserRoutes);

export { router };
export default router;
