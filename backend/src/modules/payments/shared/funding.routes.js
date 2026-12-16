import { Router } from "express";
import pool from "../../../config/db.js";
import { requireActiveAdmin } from "../../../middlewares/auth.middleware.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import ApiError from "../../../utils/ApiError.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createPayinRepository } from "./payin.repository.js";
const router = Router();
const repository = createPayinRepository(pool);
router.use(requireActiveAdmin);
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
function fundingBody(body) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 3 ||
    body.confirmed !== true ||
    typeof body.amount !== "string" ||
    typeof body.reference !== "string"
  ) {
    throw new ApiError(
      400,
      "Confirm actual cleared funding, amount and reference",
    );
  }
  return { amount: body.amount, reference: body.reference };
}
// Legacy reconciliation only; no new merchant prefunding deposits.
const readInstantFunding = asyncHandler(async (_req, res) => {
  res.json(new ApiResponse(200, await repository.getInstantFunding()));
});
router.get("/instant-funding", readInstantFunding);
if (process.env.PAYTEAM_SILVER_PG5_ROUTES_ENABLED === "true") {
  router.post(
    "/:requestId/release-t1",
    asyncHandler(async (req, res) => {
      const result = await repository.releaseT1({
        actorId: req.user.id,
        requestId: req.params.requestId,
        ...fundingBody(req.body),
      });
      res.json(new ApiResponse(200, result));
    }),
  );
}
export default router;
