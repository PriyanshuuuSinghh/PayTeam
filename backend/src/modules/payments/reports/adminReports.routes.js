import { Router } from "express";
import pool from "../../../config/db.js";
import { requireActiveAdmin } from "../../../middlewares/auth.middleware.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import { gatewayCodes } from "../payin/payinGateways.js";
import { createAdminReportsReader, createAdminInvoiceReader } from "./customerReports.js";
import { createStatusCheckCapability } from "../../admin/operations/statusCheck.service.js";

import ApiError from "../../../utils/ApiError.js";
import { createBbpsOrdersRepository } from "../bbps/bbpsOrders.repository.js";
import { createBbpsPaymentService } from "../bbps/bbpsPayment.service.js";
import { createInspayClient } from "../bbps/inspay.client.js";

export function createAdminReportsRouter({
  bbps = createBbpsPaymentService({ repository: createBbpsOrdersRepository(), client: createInspayClient() }),
  readReports = createAdminReportsReader({ db: pool, gatewayCodes, canCheck: createStatusCheckCapability() }),
  readInvoice = createAdminInvoiceReader({ db: pool }),
} = {}) {
  const router = Router();

  // Neither action accepts a status, refund amount, or provider evidence from HTTP.
  router.post("/bbps/:orderId/status", requireActiveAdmin, asyncHandler(async (req, res) => {
    if (req.body && Object.keys(req.body).length) throw new ApiError(400, "No request parameters are required");
    res.set("Cache-Control", "no-store").json(new ApiResponse(200, await bbps.refreshAdminOrder(req.params.orderId)));
  }));
  router.post("/bbps/:orderId/refund", requireActiveAdmin, asyncHandler(async (req, res) => {
    if (req.body && Object.keys(req.body).length) throw new ApiError(400, "No refund amount or status may be supplied");
    res.set("Cache-Control", "no-store").json(new ApiResponse(200, await bbps.refundAdminOrder(req.user.id, req.params.orderId)));
  }));

  router.get("/invoice/:kind/:id", requireActiveAdmin, asyncHandler(async (req, res) => {
    res.set("Cache-Control", "no-store").json(new ApiResponse(200, await readInvoice(req.params)));
  }));

  router.get("/:report", requireActiveAdmin, asyncHandler(async (req, res) => {
    const data = await readReports({ report: req.params.report, query: req.query });
    res.set("Cache-Control", "no-store").json(new ApiResponse(200, data));
  }));

  return router;
}

export default createAdminReportsRouter();
