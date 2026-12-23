import { Router } from "express";
import pool from "../../../config/db.js";
import {
  requireActiveAdmin,
  requireAuth,
} from "../../../middlewares/auth.middleware.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createFinancialService } from "./financial.service.js";
import { createRefundsService } from "./refunds.service.js";
import { createReconciliationService } from "./reconciliation.service.js";
import {
  createStatusCheckService,
  StatusCheckUnconfirmedError,
} from "./statusCheck.service.js";
import { createSupportService } from "./support.service.js";
import { createNotificationsService } from "./notifications.service.js";
import { createRiskService } from "./risk.service.js";
import { createSettingsService } from "./settings.service.js";
import { assertActor } from "./repository.js";
import { fields } from "./validation.js";

const respond = (handler) =>
  asyncHandler(async (req, res) => {
    const data = await handler(req);
    res.set("Cache-Control", "no-store").json(new ApiResponse(200, data));
  });
export function createAdminOperationsRouter({
  db = pool,
  guard = requireActiveAdmin,
  statusCheck = createStatusCheckService(db),
} = {}) {
  const router = Router();
  const finance = createFinancialService(db),
    refunds = createRefundsService(db),
    reconciliation = createReconciliationService(db, {
      canCheck: statusCheck.canCheck,
    }),
    support = createSupportService(db),
    notifications = createNotificationsService(db),
    risk = createRiskService(db),
    settings = createSettingsService(db);
  router.use(guard);
  router.get(
    "/financial/lookup",
    respond((req) => finance.preview(req.query)),
  );
  router.get(
    "/refunds/candidate",
    respond((req) => refunds.candidate(req.query)),
  );
  router.get(
    "/refunds/history",
    respond((req) => refunds.history(req.query)),
  );
  router.get(
    "/refunds/wallet-releases",
    respond((req) => finance.walletReleases(req.query)),
  );
  router.get(
    "/reconciliation/queue",
    respond((req) => reconciliation.list(req.query)),
  );
  router.post(
    "/reconciliation/check-status/:service/:requestId",
    asyncHandler(async (req, res) => {
      fields(req.body ?? {}, []);
      res.set("Cache-Control", "no-store");
      try {
        const data = await statusCheck.check(req.user.id, req.params);
        res.json(new ApiResponse(200, data));
      } catch (error) {
        // Only this guarded admin route returns the predefined verification
        // message; unrelated outages keep the normal global error handling.
        if (!(error instanceof StatusCheckUnconfirmedError)) throw error;
        res.status(503).json({
          success: false,
          code: error.code,
          message: error.message,
        });
      }
    }),
  );
  router.get(
    "/reconciliation/flagged",
    respond((req) => finance.flaggedPayments(req.query)),
  );
  for (const [path, type] of [
    ["refunds", "REFUND"],
    ["reconciliation", "RECONCILIATION"],
  ]) {
    router.get(
      `/${path}`,
      respond((req) => finance.list(type, req.query)),
    );
    router.post(
      `/${path}`,
      respond((req) => finance.create(req.user.id, type, req.body)),
    );
    router.get(
      `/${path}/:id`,
      respond((req) => finance.detail(type, req.params.id)),
    );
    router.patch(
      `/${path}/:id`,
      respond((req) =>
        finance.review(req.user.id, type, req.params.id, req.body),
      ),
    );
  }
  router.get(
    "/support",
    respond((req) => support.list(req.user.id, true, req.query)),
  );
  router.get(
    "/support/customer",
    respond((req) => support.customer(req.user.id, req.query)),
  );
  router.post(
    "/support",
    respond((req) => support.create(req.user.id, req.body, true)),
  );
  router.get(
    "/support/:id",
    respond((req) => support.detail(req.user.id, true, req.params.id)),
  );
  router.post(
    "/support/:id/replies",
    respond((req) => support.reply(req.user.id, true, req.params.id, req.body)),
  );
  router.patch(
    "/support/:id",
    respond((req) => support.update(req.user.id, req.params.id, req.body)),
  );
  router.get(
    "/notifications",
    respond((req) => notifications.list(req.query)),
  );
  router.post(
    "/notifications",
    respond((req) => notifications.publish(req.user.id, req.body)),
  );
  router.get(
    "/risk",
    respond((req) => risk.list(req.query)),
  );
  router.get(
    "/risk/:id",
    respond((req) => risk.detail(req.params.id)),
  );
  router.patch(
    "/risk/:id",
    respond((req) => risk.review(req.user.id, req.params.id, req.body)),
  );
  router.get(
    "/settings",
    respond(() => settings.detail(true)),
  );
  router.patch(
    "/settings",
    respond((req) => settings.update(req.user.id, req.body)),
  );
  return router;
}
export function createCustomerOperationsRouter({
  db = pool,
  guard = requireAuth,
} = {}) {
  const router = Router();
  const support = createSupportService(db),
    notifications = createNotificationsService(db),
    settings = createSettingsService(db);
  router.use(guard);
  router.get(
    "/support",
    respond((req) => support.list(req.user.id, false, req.query)),
  );
  router.post(
    "/support",
    respond((req) => support.create(req.user.id, req.body)),
  );
  router.get(
    "/support/:id",
    respond((req) => support.detail(req.user.id, false, req.params.id)),
  );
  router.post(
    "/support/:id/replies",
    respond((req) =>
      support.reply(req.user.id, false, req.params.id, req.body),
    ),
  );
  router.get(
    "/notifications",
    respond((req) => notifications.inbox(req.user.id, req.query)),
  );
  router.post(
    "/notifications/:id/read",
    respond((req) => notifications.markRead(req.user.id, req.params.id)),
  );
  router.get(
    "/support-settings",
    respond(async (req) => {
      await assertActor(db, req.user.id, false);
      return settings.detail(false);
    }),
  );
  return router;
}
