
import { Router } from "express";
import adminKycRoutes from "./kyc/adminKyc.routes.js";
import catalogueRoutes from "../catalogue/catalogue.routes.js";
import schemeManagementRoutes from "../scheme-management/schemeManagement.routes.js";
import silverPg5FundingRoutes from "../payments/silver-pg/silverPg5.funding.routes.js";
import { requireActiveAdmin } from "../../middlewares/auth.middleware.js";
import ApiResponse from "../../utils/ApiResponse.js";
import { getIdtoErrors, requestLatency } from "./platformHealth/requestLatency.js";
import { getBusinessPerformance } from "./businessPerformance/businessPerformance.js";
import { getBusinessInsights } from "./businessPerformance/businessInsights.js";
import { getAccountSummary } from "./businessPerformance/accountSummary.js";
import { getAddMoneySummary, getUnresolvedAddMoneyRequests } from "./analytics/analytics.service.js";

const router = Router();
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

router.get("/account-summary", requireActiveAdmin, async (_req, res, next) => {
  try {
    const data = await getAccountSummary();
    res.json(new ApiResponse(200, data));
  } catch (error) {
    next(error);
  }
});

router.get("/business-insights", requireActiveAdmin, async (req, res, next) => {
  try {
    const data = await getBusinessInsights(req.query);
    res.json(new ApiResponse(200, data));
  } catch (error) {
    next(error);
  }
});

router.get("/business-performance", requireActiveAdmin, async (req, res, next) => {
  try {
    const data = await getBusinessPerformance(req.query);
    res.json(new ApiResponse(200, data));
  } catch (error) {
    next(error);
  }
});

router.get("/platform-health", requireActiveAdmin, (_req, res) => {
  res.json(new ApiResponse(200, { apiLatency: requestLatency.snapshot(), idtoErrors: getIdtoErrors() }));
});

router.get("/analytics-summary", requireActiveAdmin, async (req, res, next) => {
  try {
    const data = await getAddMoneySummary(req.query);
    res.json(new ApiResponse(200, data));
  } catch (error) {
    next(error);
  }
});

router.get("/analytics-summary/unresolved", requireActiveAdmin, async (req, res, next) => {
  try {
    const data = await getUnresolvedAddMoneyRequests(req.query);
    res.json(new ApiResponse(200, data));
  } catch (error) {
    next(error);
  }
});

// Admin KYC routes
router.use("/kyc", adminKycRoutes);
if (process.env.PAYTEAM_SILVER_PG5_ROUTES_ENABLED === "true") router.use("/payments/silver-pg5", silverPg5FundingRoutes);
if (process.env.ADMIN_CATALOGUE_ENABLED === "true") {
  router.use("/catalogue", catalogueRoutes);
}
if (process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED === "true") {
  router.use("/schemes", schemeManagementRoutes);
}

export { router };
export default router;
