
import pool from "../../../config/db.js";
import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createMysqlPaymentRepository } from "../mysqlPayment.repository.js";
import { getBankCatalogue } from "./bankCatalogue.js";
import { approvedDmtNixasoftExecution } from "./dmtNixasoftAdapter.js";
import { configuredDmtPayoutPolicy } from "./dmtPayoutPolicy.js";
import { configuredDmtPayoutProvider } from "./dmtPayoutExecution.js";
import { readDevelopmentReceipt } from "./dmtDevelopmentPayout.js";
import {
  checkRecipientDiscovery,
  requireCustomerFinancialKyc,
} from "../../kyc/financialEligibility.js";
import { createDmtCustomerController } from "./dmtCustomer.controller.js";

// V3 recipient modules
import { recipientRepository } from "./v3/recipient.repository.js";
import { recipientController } from "./v3/recipient.controller.js";

// V3 beneficiary modules
import { beneficiaryRepository } from "./v3/beneficiary.repository.js";
import { beneficiaryService } from "./v3/beneficiary.service.js";
import { beneficiaryController } from "./v3/beneficiary.controller.js";
import { createNixasoftClient } from "./v3/nixasoftClient.js";

export function createDmtCustomerRouter({
  repository = createMysqlPaymentRepository(undefined, {
    accountVerificationExecution: approvedDmtNixasoftExecution,
  }),
  v3Repository = recipientRepository(pool),
  v3BeneficiaryRepository = beneficiaryRepository(pool),
  v3Client = createNixasoftClient(),
  catalogue = getBankCatalogue,
  startVerification = Boolean(approvedDmtNixasoftExecution),
  payoutRepositoryForMode = (mode) =>
    createMysqlPaymentRepository(undefined, {
      payoutPolicy: configuredDmtPayoutPolicy(process.env, mode),
    }),
  payoutProvider = configuredDmtPayoutProvider(),
} = {}) {
  const router = Router();

  // Existing DMT controller
  const controller = createDmtCustomerController({
    repository,
    catalogue,
    startVerification,
    payoutRepositoryForMode,
    payoutProvider,
    policyForMode: (mode) =>
      configuredDmtPayoutPolicy(process.env, mode),
  });

  // V3 recipient controller
  const contacts = recipientController(v3Repository);

  // V3 beneficiary service and controller
  const beneService = beneficiaryService(
    v3BeneficiaryRepository,
    v3Client,
  );

  const beneficiaries = beneficiaryController(
    v3BeneficiaryRepository,
    beneService,
  );

  // Common security middleware
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.use(requireCurrentUser);

  router.use((req, _res, next) => {
    if (Number(req.currentUserProfile.role_id) !== 2) {
      return next(
        new ApiError(
          403,
          "Customer access required",
          [],
          "FORBIDDEN",
        ),
      );
    }

    next();
  });

  // Common response handler
  const send = (handler, status = 200) =>
    asyncHandler(async (req, res) => {
      const data = await handler(req, req.user.id);
      res.status(status).json(new ApiResponse(status, data));
    });

  // ==========================================
  // V3 RECIPIENT ROUTES
  // ==========================================

  router.post(
    "/v3/recipients/lookup",
    checkRecipientDiscovery,
    send(contacts.lookup),
  );

  router.get(
    "/v3/recipients/:recipientId",
    checkRecipientDiscovery,
    send(contacts.read),
  );

  router.post(
    "/v3/recipients",
    requireCustomerFinancialKyc,
    send(contacts.register),
  );

  // ==========================================
  // V3 BENEFICIARY ROUTES
  // ==========================================

  router.post(
    "/v3/beneficiaries",
    requireCustomerFinancialKyc,
    send(beneficiaries.register),
  );

  router.get(
    "/v3/beneficiaries/:beneficiaryId",
    checkRecipientDiscovery,
    send(beneficiaries.read),
  );

  router.get(
    "/v3/recipients/:recipientId/beneficiaries",
    checkRecipientDiscovery,
    send(beneficiaries.list),
  );

  router.post(
    "/v3/beneficiaries/:beneficiaryId/enquiry",
    requireCustomerFinancialKyc,
    send(beneficiaries.enquire),
  );

  // ==========================================
  // EXISTING DMT ROUTES
  // ==========================================

  router.get(
    "/dev-payouts/:payoutId",
    send((req, userId) =>
      readDevelopmentReceipt({
        userId,
        payoutId: req.params.payoutId,
      }),
    ),
  );

  router.get(
    "/payout-attempts/:idempotencyKey",
    send(controller.readPayoutAttempt),
  );

  router.post(
    "/recipients/lookup",
    checkRecipientDiscovery,
    send(controller.lookupRecipient),
  );

  router.get(
    "/recipients/:recipientId",
    checkRecipientDiscovery,
    send(controller.readRecipient),
  );

  router.use(requireCustomerFinancialKyc);

  router.post(
    "/recipients",
    send(controller.registerRecipient),
  );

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

  router.post(
    "/verification-requests",
    send(controller.requestVerification),
  );

  router.post(
    "/verification-decisions",
    send(controller.decideVerification),
  );

  router.post(
    "/payout-preview",
    send(controller.previewPayout),
  );

  router.post(
    "/payout-preview/review",
    send(controller.reviewPayout),
  );

  router.post(
    "/payout-quotes",
    send(controller.issuePayoutQuote),
  );

  router.post(
    "/payout-pay",
    send(controller.payPayout),
  );

  return router;
}
