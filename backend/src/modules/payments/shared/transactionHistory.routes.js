import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createTransactionHistory } from "./transactionHistory.js";

export function createTransactionHistoryRouter({
  list = createTransactionHistory(),
} = {}) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(requireCurrentUser);
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      if (Number(req.currentUserProfile.role_id) !== 2)
        throw new ApiError(403, "Customer access required", [], "FORBIDDEN");
      const raw = req.query.offset;
      if (
        Array.isArray(raw) ||
        (raw !== undefined &&
          (!/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(Number(raw))))
      ) {
        throw new ApiError(
          400,
          "Invalid transaction history offset",
          [],
          "VALIDATION_ERROR",
        );
      }
      const data = await list({
        userId: req.user.id,
        offset: raw === undefined ? 0 : Number(raw),
      });
      res.status(200).json(new ApiResponse(200, data));
    }),
  );
  return router;
}
