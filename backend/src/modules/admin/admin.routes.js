import { Router } from "express";
import { createAdminOperationsRouter } from "./operations/operations.routes.js";
import adminKycRoutes from "./kyc/adminKyc.routes.js";
import adminReportsRoutes from "../payments/reports/adminReports.routes.js";
import securityLogsRoutes from "./security-logs/securityLogs.routes.js";
import catalogueRoutes from "../catalogue/catalogue.routes.js";
import schemeManagementRoutes from "../scheme-management/schemeManagement.routes.js";
import { requireActiveAdmin } from "../../middlewares/auth.middleware.js";
import ApiResponse from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import {
  getIdtoErrors,
  requestLatency,
} from "./platformHealth/requestLatency.js";
import { getBusinessPerformance } from "./businessPerformance/businessPerformance.js";
import { getBusinessInsights } from "./businessPerformance/businessInsights.js";
import { getAccountSummary } from "./businessPerformance/accountSummary.js";
import {
  getAddMoneySummary,
  getUnresolvedAddMoneyRequests,
} from "./analytics/analytics.service.js";
import { getAnalyticsIntelligence } from "./analytics/intelligence.service.js";
import { getDashboardActivity } from "./dashboard/dashboardActivity.service.js";
import { getDashboardSummary } from "./dashboard/dashboard.service.js";
import { createDashboardTiming } from "./dashboard/dashboardTiming.js";
import { createDevelopmentPayoutService } from "../payments/payout/dmtDevelopmentPayout.js";
import { configuredDmtPayoutProvider } from "../payments/payout/dmtPayoutExecution.js";
import { configuredDmtPayoutPolicy } from "../payments/payout/dmtPayoutPolicy.js";
import { invalid } from "../payments/payment.errors.js";
import { createMysqlPaymentRepository } from "../payments/mysqlPayment.repository.js";
import { createPayoutService } from "../payments/payout/payout.service.js";
import { createDmtReconciliationQueue } from "../payments/payout/dmtReconciliationQueue.js";

const router = Router();
const developmentPayout = createDevelopmentPayoutService({
  provider: configuredDmtPayoutProvider(),
  policyForMode: (mode) => configuredDmtPayoutPolicy(process.env, mode),
});
const listDmtReconciliation = createDmtReconciliationQueue();
router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});


// Keep the existing authorization gate; time it independently from the query.
router.get(
  "/dashboard-summary",
  (_req, res, next) => {
    res.locals.dashboardTiming = createDashboardTiming();
    next();
  },
  requireActiveAdmin,
  async (_req, res, next) => {
    const timing = res.locals.dashboardTiming;
    timing.authorized(res);
    try {
      const data = await getDashboardSummary();
      timing.summaryFinished(res);
      data.system = {
        apiLatency: requestLatency.snapshot(),
        idtoErrors: getIdtoErrors(),
        healthScope: "process-local rolling telemetry; not uptime monitoring",
      };
      res.json(new ApiResponse(200, data));
    } catch (error) {
      timing.summaryFinished(res);
      next(error);
    }
  },
);

router.get("/dashboard-activity", requireActiveAdmin, async (req, res, next) => {
  try {
    res.json(new ApiResponse(200, await getDashboardActivity(req.query)));
  } catch (error) {
    next(error);
  }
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

router.get(
  "/business-performance",
  requireActiveAdmin,
  async (req, res, next) => {
    try {
      const data = await getBusinessPerformance(req.query);
      res.json(new ApiResponse(200, data));
    } catch (error) {
      next(error);
    }
  },
);

router.get("/platform-health", requireActiveAdmin, (_req, res) => {
  res.json(
    new ApiResponse(200, {
      apiLatency: requestLatency.snapshot(),
      idtoErrors: getIdtoErrors(),
    }),
  );
});

router.get("/analytics-intelligence", requireActiveAdmin, async (req, res, next) => {
  try {
    const data = await getAnalyticsIntelligence(req.query);
    res.json(new ApiResponse(200, data));
  } catch (error) {
    next(error);
  }
});

router.get("/analytics-summary", requireActiveAdmin, async (req, res, next) => {
  try {
    const data = await getAddMoneySummary(req.query);
    res.json(new ApiResponse(200, data));
  } catch (error) {
    next(error);
  }
});

router.get(
  "/analytics-summary/unresolved",
  requireActiveAdmin,
  async (req, res, next) => {
    try {
      const data = await getUnresolvedAddMoneyRequests(req.query);
      res.json(new ApiResponse(200, data));
    } catch (error) {
      next(error);
    }
  },
);

// An admin records an outcome observed in NixaSoft's dashboard. No public
// callback can finalize a payout without an authenticated provider contract.
if (developmentPayout)
  router.post(
    "/dmt-development-payouts/:requestId/reconcile",
    requireActiveAdmin,
    async (req, res, next) => {
      try {
        const fields = req.body;
        if (
          !fields ||
          typeof fields !== "object" ||
          Array.isArray(fields) ||
          Object.keys(fields).some(
            (key) =>
              !["amount", "status", "evidenceReference", "utr"].includes(key),
          )
        ) {
          throw invalid("Unexpected reconciliation fields");
        }
        const data = await developmentPayout.reconcile({
          ...fields,
          adminId: req.user.id,
          requestId: req.params.requestId,
        });
        res.json(new ApiResponse(200, data));
      } catch (error) {
        next(error);
      }
    },
  );

// An admin confirms the definitive result against NixaSoft's dashboard.
// Only this authenticated operation may settle an unresolved funded DMT hold.
router.post(
  "/dmt-funded-payouts/:requestId/reconcile",
  requireActiveAdmin,
  async (req, res, next) => {
    try {
      if (process.env.NIXASOFT_DMT_PAYOUT_ENABLED !== "true")
        throw new ApiError(503, "DMT payout reconciliation is disabled", [], "NOT_CONFIGURED");
      const fields = req.body;
      if (
        !fields ||
        typeof fields !== "object" ||
        Array.isArray(fields) ||
        Object.keys(fields).length < 3 ||
        Object.keys(fields).length > 4 ||
        !["amount", "status", "evidenceReference"].every((key) =>
          Object.hasOwn(fields, key),
        ) ||
        Object.keys(fields).some(
          (key) =>
            !["amount", "status", "evidenceReference", "utr"].includes(key),
        )
      ) {
        throw invalid("Unexpected payout reconciliation fields");
      }
      const repository = createMysqlPaymentRepository();
      const result = await repository.reconcileDmtPayout({
        ...fields,
        adminId: req.user.id,
        requestId: req.params.requestId,
      });
      const receipt = await createPayoutService({ repository }).getPayout({
        userId: result.user_id,
        payoutId: result.id,
      });
      res.json(new ApiResponse(200, receipt));
    } catch (error) {
      next(error);
    }
  },
);

router.get(
  "/dmt-payouts/reconciliation-queue",
  requireActiveAdmin,
  async (req, res, next) => {
    try {
      const raw = req.query.offset;
      if (
        Array.isArray(raw) ||
        (raw !== undefined && !/^(0|[1-9]\d{0,6})$/.test(raw))
      ) {
        throw invalid("Invalid reconciliation offset");
      }
      const data = await listDmtReconciliation({
        offset: raw === undefined ? 0 : Number(raw),
        developmentAvailable: Boolean(developmentPayout),
      });
      res.json(new ApiResponse(200, data));
    } catch (error) {
      next(error);
    }
  },
);

// Admin KYC routes
router.use("/kyc", adminKycRoutes);
router.use("/reports", adminReportsRoutes);
router.use("/operations", createAdminOperationsRouter());

router.use(securityLogsRoutes);


if (process.env.ADMIN_CATALOGUE_ENABLED === "true") {
  router.use("/catalogue", catalogueRoutes);
}
if (process.env.ADMIN_SCHEME_MANAGEMENT_ENABLED === "true") {
  router.use("/schemes", schemeManagementRoutes);
}

export { router };
export default router;
