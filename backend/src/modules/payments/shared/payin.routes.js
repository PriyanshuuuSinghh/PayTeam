import { Router } from "express";
import pool from "../../../config/db.js";
import { requireAuth } from "../../../middlewares/auth.middleware.js";
import { createPayinService } from "../payin.service.js";
import { gatewayCodes } from "../payinGateways.js";
import { createCustomerDashboardReader } from "./customerDashboard.js";
import { createPayinController } from "./payin.controller.js";
import { createPg5Throttle } from "./payinThrottle.js";

function createSilverPg5Router({
  service = createPayinService(pool),
  throttle = createPg5Throttle(),
  dashboardReader = createCustomerDashboardReader({ db: pool, payinService: service, gatewayCodes }),
} = {}) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.use(requireAuth);
  const controller = createPayinController({ service, throttle, dashboardReader });

  router.get("/dashboard/overview", controller.dashboard);
  router.get("/customer/activity", controller.activity);
  router.get("/customer/activity/payouts", controller.payoutActivity);
  router.get("/add-money/overview", controller.overview);
  router.get("/add-money/gateways", controller.listGateways);
  router.post("/add-money/preview", controller.preview);
  router.post("/add-money", controller.initiate);
  router.get("/:requestId", controller.getStatus);
  router.post("/:requestId/refresh", controller.refresh);
  return router;
}

export { createSilverPg5Router, createPg5Throttle };
