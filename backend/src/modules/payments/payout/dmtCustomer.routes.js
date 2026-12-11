import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createMysqlPaymentRepository } from "../mysqlPayment.repository.js";
import { createPayoutReceiptRepository } from "./payoutReceipt.repository.js";
import { getBankCatalogue } from "./bankCatalogue.js";
import { approvedDmtNixasoftExecution } from "./dmtNixasoftAdapter.js";
import { configuredDmtPayoutPolicy } from "./dmtPayoutPolicy.js";
import { configuredDmtPayoutProvider } from "./dmtPayoutExecution.js";
import { createDevelopmentPayoutService } from "./dmtDevelopmentPayout.js";
import { createDmtCustomerController } from "./dmtCustomer.controller.js";

export function createDmtCustomerRouter({
  repository,
  receiptRepository = repository ?? createPayoutReceiptRepository(),
  catalogue = getBankCatalogue,
  startVerification = Boolean(approvedDmtNixasoftExecution),
  payoutRepositoryForMode = (mode) =>
    createMysqlPaymentRepository(undefined, {
      payoutPolicy: configuredDmtPayoutPolicy(process.env, mode),
    }),
  payoutProvider = configuredDmtPayoutProvider(),
  developmentPayoutService = createDevelopmentPayoutService({
    provider: payoutProvider,
    policyForMode: (mode) => configuredDmtPayoutPolicy(process.env, mode),
  }),
} = {}) {
  const router = Router();
  const controller = createDmtCustomerController({
    repository: repository ?? createMysqlPaymentRepository(undefined, {
      accountVerificationExecution: approvedDmtNixasoftExecution,
    }),
    receiptRepository,
    catalogue,
    startVerification,
    payoutRepositoryForMode,
    payoutProvider,
    developmentPayoutService,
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

  router.post("/recipients/lookup", send(controller.lookupRecipient));
  router.post("/recipients", send(controller.registerRecipient));
  router.get("/recipients/:recipientId", send(controller.readRecipient));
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
  router.post("/payout-quotes", send(controller.issuePayoutQuote));
  router.post("/payout-pay", send(controller.payPayout));
  router.get("/payouts/:payoutId", send(controller.readPayout));
  router.get("/dev-payouts/:payoutId", send(controller.readDevelopmentPayout));
  router.get(
    "/payout-attempts/:idempotencyKey",
    send(controller.readPayoutAttempt),
  );

  return router;
}
