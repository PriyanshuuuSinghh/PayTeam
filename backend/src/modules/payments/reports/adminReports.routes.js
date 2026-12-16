import { Router } from "express";
import pool from "../../../config/db.js";
import { requireActiveAdmin } from "../../../middlewares/auth.middleware.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import { gatewayCodes } from "../payin/payinGateways.js";
import { createAdminReportsReader } from "./customerReports.js";

const router = Router();
const readReports = createAdminReportsReader({ db: pool, gatewayCodes });

router.get("/:report", requireActiveAdmin, asyncHandler(async (req, res) => {
  const data = await readReports({ report: req.params.report, query: req.query });
  res.set("Cache-Control", "no-store").json(new ApiResponse(200, data));
}));

export default router;
