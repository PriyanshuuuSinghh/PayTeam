import { Router } from "express";
import pool from "../../../config/db.js";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createCoinsService } from "./coins.service.js";

export function createCoinsRouter({ service = createCoinsService(pool) } = {}) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(requireCurrentUser);
  router.use((req, _res, next) => {
    if (Number(req.currentUserProfile.role_id) !== 2)
      return next(new ApiError(403, "Customer access required", [], "FORBIDDEN"));
    next();
  });
  router.post("/claim", asyncHandler(async (req, res) => {
    const data = await service.claim(req.user.id, req.body, req.get("Idempotency-Key"));
    res.json(new ApiResponse(200, data));
  }));
  router.get("/history", asyncHandler(async (req, res) => {
    res.json(new ApiResponse(200, await service.history(req.user.id, req.query)));
  }));
  return router;
}
