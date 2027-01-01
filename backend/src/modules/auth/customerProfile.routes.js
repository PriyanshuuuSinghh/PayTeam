import { Router } from "express";
import { requireCurrentUser } from "../../middlewares/auth.middleware.js";
import asyncHandler from "../../utils/asyncHandler.js";
import ApiError from "../../utils/ApiError.js";
import { getOwnProfileSelfie } from "../kyc/media/profileSelfie.service.js";

const router = Router();

// The authenticated subject is the only accepted photo owner.
router.get("/selfie", requireCurrentUser, asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (Number(req.currentUserProfile?.role_id) !== 2)
    throw new ApiError(403, "Customer access required");
  if (Object.keys(req.query).length)
    throw new ApiError(400, "Unexpected profile selfie parameters");
  const data = await getOwnProfileSelfie(req.user.id);
  res.json({ success: true, data });
}));

export default router;
