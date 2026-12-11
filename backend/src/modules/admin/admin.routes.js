
import { Router } from "express";
import adminKycRoutes from "./kyc/adminKyc.routes.js";
import catalogueRoutes from "../catalogue/catalogue.routes.js";
import schemeManagementRoutes from "../scheme-management/schemeManagement.routes.js";
import silverPg5FundingRoutes from "../payments/shared/funding.routes.js";
import { requireActiveAdmin } from "../../middlewares/auth.middleware.js";
import ApiResponse from "../../utils/ApiResponse.js";
import { getIdtoErrors, requestLatency } from "./platformHealth/requestLatency.js";
import { getBusinessPerformance } from "./businessPerformance/businessPerformance.js";
import { getBusinessInsights } from "./businessPerformance/businessInsights.js";
import { getAccountSummary } from "./businessPerformance/accountSummary.js";
import { getAddMoneySummary, getUnresolvedAddMoneyRequests } from "./analytics/analytics.service.js";
import { createDevelopmentPayoutService } from "../payments/payout/dmtDevelopmentPayout.js";
import { configuredDmtPayoutProvider } from "../payments/payout/dmtPayoutExecution.js";
import { configuredDmtPayoutPolicy } from "../payments/payout/dmtPayoutPolicy.js";
import { createMysqlPaymentRepository } from "../payments/mysqlPayment.repository.js";
import { createDmtReconciliationQueue } from "../payments/payout/dmtReconciliationQueue.js";
import { createDmtFundedReconciliationService } from "../payments/payout/dmtFundedReconciliation.service.js";
import {
  createDmtDevelopmentReconciliationController,
  createDmtFundedReconciliationController,
  createDmtReconciliationQueueController,
} from "./reconciliation/dmtReconciliation.controller.js";

const router = Router();
const developmentPayout = createDevelopmentPayoutService({ provider: configuredDmtPayoutProvider(),
  policyForMode: mode => configuredDmtPayoutPolicy(process.env, mode) });
const listDmtReconciliation = createDmtReconciliationQueue();
const reconcileFundedPayout = createDmtFundedReconciliationService({
  repository: createMysqlPaymentRepository(),
});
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

// An admin records an outcome observed in NixaSoft's dashboard. No public
// callback can finalize a payout without an authenticated provider contract.
if (developmentPayout) {
  router.post(
    "/dmt-development-payouts/:requestId/reconcile",
    requireActiveAdmin,
    createDmtDevelopmentReconciliationController({
      reconcileDevelopmentPayout: developmentPayout.reconcile,
    }),
  );
}

// An admin confirms the definitive result against NixaSoft's dashboard.
// Only this authenticated operation may settle an unresolved funded DMT hold.
router.post(
  "/dmt-funded-payouts/:requestId/reconcile",
  requireActiveAdmin,
  createDmtFundedReconciliationController({ reconcileFundedPayout }),
);

router.get(
  "/dmt-payouts/reconciliation-queue",
  requireActiveAdmin,
  createDmtReconciliationQueueController({
    list: listDmtReconciliation,
    developmentAvailable: Boolean(developmentPayout),
  }),
);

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
