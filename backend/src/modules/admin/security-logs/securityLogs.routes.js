import { Router } from "express";
import { requireActiveAdmin } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { listSecurityLogs, readSecurityLogHealth } from "./securityLogs.model.js";
import { parseLogQuery } from "./securityLogs.utils.js";

const router = Router();
function list(mode) {
  return asyncHandler(async (req, res) => {
    let filters;
    try { filters = parseLogQuery(req.query, mode); }
    catch (error) { throw new ApiError(400, error.message, "VALIDATION_ERROR"); }
    res.set("Cache-Control", "no-store").json(new ApiResponse(200, await listSecurityLogs(filters, mode)));
  });
}
router.get("/security-logs/health", requireActiveAdmin, asyncHandler(async (_req, res) => {
  res.set("Cache-Control", "no-store").json(new ApiResponse(200, await readSecurityLogHealth()));
}));
router.get("/login-logs", requireActiveAdmin, list("login"));
router.get("/activity-logs", requireActiveAdmin, list("admin"));
export default router;
