import { Router } from "express";
import pool from "../../../config/db.js";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import { gatewayCodes } from "../payin/payinGateways.js";
import { createCustomerReportsReader } from "./customerReports.js";

export function createCustomerReportsRouter({
  reader = createCustomerReportsReader({ db: pool, gatewayCodes }),
} = {}) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.get(
    "/:report",
    requireAuth,
    asyncHandler(async (req, res) => {
      const data = await reader({
        userId: req.user.id,
        report: req.params.report,
        query: req.query,
      });
      res.json(new ApiResponse(200, data));
    }),
  );
  return router;
}
