import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createTransactionHistory, parseHistoryOffset } from "./transactionHistory.js";

export function createTransactionHistoryRouter({ list = createTransactionHistory() } = {}) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.use(requireCurrentUser);
  router.get("/", asyncHandler(async (req, res) => {
    if (Number(req.currentUserProfile.role_id) !== 2) throw new ApiError(403, "Customer access required", [], "FORBIDDEN");
    const data = await list({ userId: req.user.id, offset: parseHistoryOffset(req.query.offset) });
    res.status(200).json(new ApiResponse(200, data));
  }));
  return router;
}
