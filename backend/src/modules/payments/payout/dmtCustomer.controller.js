import { invalid } from "../payment.errors.js";
import { createDmtRecipientService } from "./dmtRecipient.service.js";
import { createDmtVerificationService } from "./dmtVerification.service.js";
import { createDmtPayoutReadService } from "./dmtPayoutRead.service.js";
import { createDmtPayoutConfirmationService } from "./dmtPayoutConfirmation.service.js";
import { createDmtPayoutRepositoryResolver } from "./dmtPayoutPolicy.js";
import { createDmtPayoutQuoteService } from "./dmtPayoutQuote.service.js";

function requestBody(req, keys) {
  const value = req.body;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  ) {
    throw invalid("Unexpected DMT request fields");
  }
  return value;
}

export function createDmtCustomerController({
  repository,
  receiptRepository = repository,
  catalogue,
  startVerification,
  payoutRepositoryForMode,
  payoutProvider,
  developmentPayoutService,
  policyForMode,
}) {
  if (
    !repository ||
    typeof catalogue !== "function" ||
    typeof payoutRepositoryForMode !== "function" ||
    typeof policyForMode !== "function"
  ) {
    throw new TypeError("DMT customer controller dependencies are incomplete");
  }

  const resolvePayoutRepository = createDmtPayoutRepositoryResolver({
    payoutProvider,
    policyForMode,
    payoutRepositoryForMode,
  });
  const payoutQuoteService = createDmtPayoutQuoteService({
    repository,
    resolvePayoutRepository,
    developmentPayoutAvailable: Boolean(developmentPayoutService),
  });
  const payoutConfirmationService = createDmtPayoutConfirmationService({
    resolvePayoutRepository,
    payoutProvider,
    developmentPayoutService,
  });
  const recipientService = createDmtRecipientService({
    repository, catalogue, payoutProvider, policyForMode, developmentPayoutService, startVerification,
  });
  const verificationService = createDmtVerificationService({ repository, startVerification });
  const payoutReadService = createDmtPayoutReadService({ repository, receiptRepository, developmentPayoutService });

  return Object.freeze({
    lookupRecipient(req, userId) {
      return recipientService.getRecipient({ ...requestBody(req, ["recipientNumber"]), userId });
    },

    registerRecipient(req, userId) {
      const fields = requestBody(req, ["recipientNumber", "fullName", "city", "dateOfBirth"]);
      return recipientService.registerRecipient({ ...fields, userId });
    },

    readRecipient(req, userId) {
      return recipientService.getRecipient({ userId, recipientId: req.params.recipientId });
    },

    readVerifiedDestination(req, userId) {
      return recipientService.readVerifiedDestination({
        userId, recipientId: req.params.recipientId, beneficiaryId: req.params.beneficiaryId,
      });
    },

    archiveBank(req, userId) {
      return recipientService.archiveBank({
        userId, recipientId: req.params.recipientId, beneficiaryId: req.params.beneficiaryId,
      });
    },

    quoteVerificationFee(req, userId) {
      return verificationService.quoteVerificationFee({ userId, beneficiaryId: req.params.beneficiaryId });
    },

    listBanks(req) {
      return recipientService.listBanks(req.query);
    },

    saveBank(req, userId) {
      const fields = requestBody(req, [
        "recipientId", "bankId", "accountNumber", "accountNumberConfirmation", "accountHolderName",
      ]);
      return recipientService.saveBank({ ...fields, userId });
    },

    requestVerification(req, userId) {
      const fields = startVerification
        ? [
            "beneficiaryId",
            "expectedChargePaise",
            "expectedSchemeVersionId",
            "expectedFeeWaived",
            ...(Object.hasOwn(req.body || {}, "retryUnknown")
              ? ["retryUnknown"]
              : []),
          ]
        : ["beneficiaryId"];
      return verificationService.requestVerification({ ...requestBody(req, fields), userId });
    },

    decideVerification(req, userId) {
      const fields = requestBody(req, ["beneficiaryId", "attemptId", "decision"]);
      return verificationService.decideVerification({ ...fields, userId });
    },

    previewPayout(req, userId) {
      return payoutQuoteService.previewPayout({
        ...requestBody(req, ["recipientId", "beneficiaryId", "amount", "mode"]),
        userId,
      });
    },

    reviewPayout(req, userId) {
      const body = requestBody(req, [
        "id",
        "fingerprint",
        "recipientId",
        "beneficiaryId",
        "amount",
        "mode",
      ]);
      return payoutQuoteService.reviewPayout({ ...body, userId });
    },

    issuePayoutQuote(req, userId) {
      const body = requestBody(req, [
        "id",
        "fingerprint",
        "recipientId",
        "beneficiaryId",
        "amount",
        "mode",
        ...(Object.hasOwn(req.body || {}, "fundingMode")
          ? ["fundingMode"]
          : []),
      ]);
      return payoutQuoteService.issuePayoutQuote({ ...body, userId });
    },

    payPayout(req, userId) {
      const body = requestBody(req, [
        "quoteId",
        "fingerprint",
        "mode",
        "recipientNumber",
        "emailId",
        "latitude",
        "longitude",
      ]);
      return payoutConfirmationService.confirmPayout({
        ...body,
        userId,
        idempotencyKey: req.get("Idempotency-Key"),
      });
    },

    readPayout(req, userId) {
      return payoutReadService.getPayout({ userId, payoutId: req.params.payoutId });
    },

    readDevelopmentPayout(req, userId) {
      return payoutReadService.readDevelopmentPayout({ userId, payoutId: req.params.payoutId });
    },

    readPayoutAttempt(req, userId) {
      return payoutReadService.readPayoutAttempt({ userId, idempotencyKey: req.params.idempotencyKey });
    },
  });
}
