import pool from "../../../config/db.js";
import { customerDmtEnabled } from "../../scheme-management/transferPricing.service.js";
import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createMysqlPaymentRepository } from "../mysqlPayment.repository.js";
import { getBankCatalogue } from "./beneficiaries/bankCatalogue.js";
import { approvedDmtNixasoftExecution } from "./providers/nixasoft/dmtNixasoftAdapter.js";
import { configuredDmtPayoutPolicy } from "./transfer/dmtPayoutPolicy.js";
import { configuredDmtPayoutProvider } from "./dispatch/dmtPayoutExecution.js";
import { readDevelopmentReceipt } from "./history/dmtDevelopmentPayout.js";
import { checkRecipientDiscovery, requireCustomerFinancialKyc } from "../../kyc/financialEligibility.js";
import { createDmtCustomerController } from "./dmtCustomer.controller.js";

export function createDmtCustomerRouter({
  repository = createMysqlPaymentRepository(undefined, {
    accountVerificationExecution: approvedDmtNixasoftExecution,
  }),
  serviceEnabled = userId => customerDmtEnabled(pool, userId),
  catalogue = getBankCatalogue,
  startVerification = Boolean(approvedDmtNixasoftExecution),
  payoutRepositoryForMode = (mode) =>
    createMysqlPaymentRepository(undefined, {
      payoutPolicy: configuredDmtPayoutPolicy(process.env, mode),
    }),
  payoutProvider = configuredDmtPayoutProvider(),
} = {}) {
  const router = Router();
  const controller = createDmtCustomerController({
    repository,
    catalogue,
    startVerification,
    payoutRepositoryForMode,
    payoutProvider,
    policyForMode: (mode) => configuredDmtPayoutPolicy(process.env, mode),
  });

  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(requireCurrentUser);
  router.use((req, _res, next) => {
    if (Number(req.currentUserProfile.role_id) !== 2) {
      return next(
        new ApiError(403, "Customer access required", [], "FORBIDDEN"),
      );
    }
    next();
  });

  const send = (handler, status = 200) =>
    asyncHandler(async (req, res) => {
      const data = await handler(req, req.user.id);
      res.status(status).json(new ApiResponse(status, data));
    });

  router.get("/dev-payouts/:payoutId", send((req, userId) =>
    readDevelopmentReceipt({ userId, payoutId: req.params.payoutId }),
  ));
  router.get(
    "/payout-attempts/:idempotencyKey",
    send(controller.readPayoutAttempt),
  );
  const requireDmtEnabled = asyncHandler(async (req, _res, next) => {
    if (!(await serviceEnabled(req.user.id)))
      throw new ApiError(403, "Payout is unavailable for this scheme", [], "DMT_UNAVAILABLE");
    next();
  });
  router.post("/recipients/lookup", checkRecipientDiscovery, requireDmtEnabled, send(controller.lookupRecipient));
  router.get("/recipients/:recipientId", checkRecipientDiscovery, requireDmtEnabled, send(controller.readRecipient));
  router.use(requireCustomerFinancialKyc, requireDmtEnabled);
  router.post("/recipients", send(controller.registerRecipient));
  router.get(
    "/recipients/:recipientId/banks/:beneficiaryId/destination",
    send(controller.readVerifiedDestination),
  );
  router.delete(
    "/recipients/:recipientId/banks/:beneficiaryId",
    send(controller.archiveBank),
  );
  router.get(
    "/verification-fees/:beneficiaryId",
    send(controller.quoteVerificationFee),
  );
  router.get("/banks", send(controller.listBanks));
  router.post("/banks", send(controller.saveBank));
  router.post("/verification-requests", send(controller.requestVerification));
  router.post("/verification-decisions", send(controller.decideVerification));
  router.post("/payout-preview", send(controller.previewPayout));
  router.post("/payout-preview/review", send(controller.reviewPayout));
  router.post("/payout-quotes", send(controller.reviewWalletPayout));
  router.post("/payout-pay", send(controller.payPayout));
  return router;
}
