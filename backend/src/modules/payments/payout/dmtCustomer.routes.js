import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createMysqlPaymentRepository } from "../mysqlPayment.repository.js";
import { invalid } from "../payment.errors.js";
import { getBankCatalogue } from "./bankCatalogue.js";
import { dmtPreviewModes } from "./dmtCustomer.js";
import { approvedDmtNixasoftExecution } from "./dmtNixasoftAdapter.js";
import { configuredDmtPayoutPolicy } from "./dmtPayoutPolicy.js";
import { configuredDmtPayoutProvider, dispatchDmtPayout } from "./dmtPayoutExecution.js";
import { createDevelopmentPayoutService } from "./dmtDevelopmentPayout.js";
import { createPayoutService } from "./payout.service.js";

function body(req, keys) {
  const value = req.body;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw invalid("Unexpected DMT request fields");
  }
  return value;
}

export function createDmtCustomerRouter({
  repository = createMysqlPaymentRepository(undefined, { accountVerificationExecution: approvedDmtNixasoftExecution }),
  catalogue = getBankCatalogue,
  startVerification = Boolean(approvedDmtNixasoftExecution),
  payoutRepositoryForMode = mode => createMysqlPaymentRepository(undefined,
    { payoutPolicy: configuredDmtPayoutPolicy(process.env, mode) }),
  payoutProvider = configuredDmtPayoutProvider(),
  developmentPayoutService = createDevelopmentPayoutService({ provider: payoutProvider,
    policyForMode: mode => configuredDmtPayoutPolicy(process.env, mode) }),
} = {}) {
  const router = Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.use(requireCurrentUser);
  router.use((req, _res, next) => {
    if (Number(req.currentUserProfile.role_id) !== 2) return next(new ApiError(403, "Customer access required", [], "FORBIDDEN"));
    next();
  });
  const send = (work, status = 200) => asyncHandler(async (req, res) => {
    res.status(status).json(new ApiResponse(status, await work(req, req.user.id)));
  });
  const payoutModes = payoutProvider ? dmtPreviewModes.filter(mode => {
    try { return Boolean(configuredDmtPayoutPolicy(process.env, mode)); } catch { return false; }
  }) : [];
  const withCapabilities = async (recipient, userId) => ({ ...recipient, capabilities: {
    previewModes: dmtPreviewModes,
    payoutModes,
    ...(developmentPayoutService ? { developmentUnfunded: true } : {}),
    verificationRequests: startVerification ? "SUBMISSION" : "RECORD_ONLY",
    verificationAvailable: await repository.canRequestDmtVerification(userId),
  } });

  router.post("/recipients/lookup", send(async (req, userId) =>
    withCapabilities(await repository.getDmtRecipient({ ...body(req, ["recipientNumber"]), userId }), userId)));
  router.post("/recipients", send(async (req, userId) => {
    const details = body(req, ["recipientNumber", "fullName", "city", "dateOfBirth"]);
    const recipientId = await repository.registerDmtRecipient({ ...details, userId });
    return withCapabilities(await repository.getDmtRecipient({ recipientId, userId }), userId);
  }));
  router.get("/recipients/:recipientId", send(async (req, userId) =>
    withCapabilities(await repository.getDmtRecipient({ recipientId: req.params.recipientId, userId }), userId)));
  router.get("/recipients/:recipientId/banks/:beneficiaryId/destination", send((req, userId) =>
    repository.getVerifiedBankDestination({ userId, recipientId: req.params.recipientId, beneficiaryId: req.params.beneficiaryId })));
  router.delete("/recipients/:recipientId/banks/:beneficiaryId", send(async (req, userId) => {
    const recipientId = req.params.recipientId;
    await repository.archiveUnknownBank({ userId, recipientId, beneficiaryId: req.params.beneficiaryId });
    return withCapabilities(await repository.getDmtRecipient({ userId, recipientId }), userId);
  }));
  router.get("/verification-fees/:beneficiaryId", send((req, userId) =>
    repository.quoteDmtVerificationFee({ userId, beneficiaryId: req.params.beneficiaryId })));
  router.get("/banks", send(req => catalogue().list(req.query)));
  router.post("/banks", send(async (req, userId) => {
    const { recipientId, bankId, accountNumber, accountNumberConfirmation, accountHolderName } =
      body(req, ["recipientId", "bankId", "accountNumber", "accountNumberConfirmation", "accountHolderName"]);
    const number = typeof accountNumber === "string" ? accountNumber.trim() : "";
    if (!/^\d{9,18}$/.test(number)) throw invalid("Enter a valid bank account number", "DMT_BANK_ACCOUNT_INVALID");
    if (typeof accountNumberConfirmation !== "string" || number !== accountNumberConfirmation.trim()) {
      throw invalid("Account numbers do not match", "DMT_BANK_ACCOUNT_MISMATCH");
    }
    const holder = typeof accountHolderName === "string" ? accountHolderName.normalize("NFKC").trim() : "";
    if (!holder || holder.length > 120 || !/^[\p{L}\p{M}][\p{L}\p{M} .’'-]*$/u.test(holder)) {
      throw invalid("Enter a valid account holder name", "DMT_BANK_HOLDER_INVALID");
    }
    const selected = catalogue().requireBank(bankId);
    const bank = await repository.addBankDestination({ userId, recipientId,
      details: { accountNumber: number, ifscCode: selected.ifsc }, catalogueBank: { id: selected.id, name: selected.name, holder } });
    const recipient = await repository.getDmtRecipient({ userId, recipientId });
    return { bank: { id: bank.id }, recipient: await withCapabilities(recipient, userId) };
  }));
  router.post("/verification-requests", send(async (req, userId) => {
    const fields = startVerification ? ["beneficiaryId", "expectedChargePaise", "expectedSchemeVersionId", "expectedFeeWaived",
      ...(Object.hasOwn(req.body || {}, "retryUnknown") ? ["retryUnknown"] : [])] : ["beneficiaryId"];
    const attempt = await repository.requestDmtVerification({ ...body(req, fields), userId },
      { recordOnly: !startVerification });
    if (startVerification && attempt.status === "QUEUED") await repository.processAccountVerification(attempt.attemptId);
    if (startVerification && attempt.status === "SUBMITTED") await repository.recoverAccountVerification(attempt.attemptId);
    return { attemptId: attempt.attemptId };
  }));
  router.post("/verification-decisions", send(async (req, userId) => {
    const decision = await repository.decideDmtVerification({ ...body(req, ["beneficiaryId", "attemptId", "decision"]), userId });
    if (!decision) throw new ApiError(404, "Saved bank verification not found", [], "NOT_FOUND");
    return decision;
  }));
  router.post("/payout-preview", send((req, userId) =>
    repository.previewDmtPayout({ ...body(req, ["recipientId", "beneficiaryId", "amount", "mode"]), userId })));
  router.post("/payout-preview/review", send((req, userId) => {
    const { id, fingerprint, ...terms } = body(req, ["id", "fingerprint", "recipientId", "beneficiaryId", "amount", "mode"]);
    return repository.previewDmtPayout({ ...terms, userId }, { id, fingerprint });
  }));
  const payoutRepository = mode => {
    if (!payoutProvider) throw new ApiError(503, "DMT payouts are disabled", [], "NOT_CONFIGURED");
    try { configuredDmtPayoutPolicy(process.env, mode); }
    catch { throw new ApiError(503, "Approved DMT payout limits or mode are unavailable", [], "PAYOUT_POLICY_BLOCKED"); }
    return payoutRepositoryForMode(mode);
  };
  router.post("/payout-quotes", send(async (req, userId) => {
    const { id, fingerprint, recipientId, beneficiaryId, amount, mode, fundingMode = "WALLET" } =
      body(req, ["id", "fingerprint", "recipientId", "beneficiaryId", "amount", "mode",
        ...(Object.hasOwn(req.body || {}, "fundingMode") ? ["fundingMode"] : [])]);
    if (fundingMode !== "WALLET" && fundingMode !== "DEVELOPMENT_TEST") throw invalid("Choose a valid payout funding mode");
    if (fundingMode === "DEVELOPMENT_TEST" && !developmentPayoutService) {
      throw new ApiError(403, "Development provider testing is unavailable", [], "PAYOUT_POLICY_BLOCKED");
    }
    const repo = payoutRepository(mode);
    const preview = await repository.previewDmtPayout({ userId, recipientId, beneficiaryId, amount, mode }, { id, fingerprint });
    const quote = await repo.issuePayoutQuote({ userId, beneficiaryId, principalPaise: preview.enteredAmountPaise, fundingMode });
    if (quote.fundingMode !== fundingMode || quote.principalPaise !== preview.transferAmountPaise || quote.verificationEvidenceId !== preview.verificationEvidenceId ||
        quote.recipientId !== recipientId || quote.transferMode !== mode ||
        BigInt(quote.feePaise) !== BigInt(preview.slabChargePaise) + BigInt(preview.instantChargePaise) ||
        quote.taxPaise !== "0" || quote.discountPaise !== "0" ||
        quote.enteredAmountPaise !== preview.enteredAmountPaise ||
        quote.totalDebitPaise !== preview.enteredAmountPaise ||
        BigInt(quote.totalDebitPaise) !== BigInt(quote.principalPaise) + BigInt(quote.feePaise)) {
      throw new ApiError(409, "Payout terms changed; review again", [], "DMT_PREVIEW_CHANGED");
    }
    return quote;
  }));
  router.post("/payout-pay", send(async (req, userId) => {
    const { quoteId, fingerprint, mode, recipientNumber, emailId, latitude, longitude } =
      body(req, ["quoteId", "fingerprint", "mode", "recipientNumber", "emailId", "latitude", "longitude"]);
    const repo = payoutRepository(mode);
    const idempotencyKey = req.get("Idempotency-Key");
    const fundingMode = await repo.payoutQuoteFundingMode({ userId, quoteId });
    if (!fundingMode) throw new ApiError(404, "Payout quote not found", [], "NOT_FOUND");
    if (fundingMode === "DEVELOPMENT_TEST") {
      if (!developmentPayoutService) throw new ApiError(403, "Development provider testing is unavailable", [], "PAYOUT_POLICY_BLOCKED");
      return developmentPayoutService.confirm({ userId, quoteId, fingerprint,
        idempotencyKey, mode, dispatchDetails: { mobileNumber: recipientNumber, emailId, latitude, longitude } });
    }
    if (fundingMode !== "WALLET") throw invalid("Invalid payout funding mode");
    const result = await repo.confirmPayoutQuote({ userId, quoteId, fingerprint, idempotencyKey,
      dispatchDetails: { mobileNumber: recipientNumber, emailId, latitude, longitude } });
    if (result.created) await dispatchDmtPayout(repo, payoutProvider, result.transaction.request_id);
    return createPayoutService({ repository: repo }).getPayout({ userId, payoutId: result.transaction.id });
  }));
  router.get("/dev-payouts/:payoutId", send((req, userId) => {
    if (!developmentPayoutService) throw new ApiError(404, "Payout not found", [], "NOT_FOUND");
    return developmentPayoutService.read({ userId, payoutId: req.params.payoutId });
  }));
  router.get("/payout-attempts/:idempotencyKey", send(async (req, userId) => {
    const key = req.params.idempotencyKey;
    const development = developmentPayoutService && await developmentPayoutService.readByKey({ userId, idempotencyKey: key });
    const funded = await repository.findIdempotentPayout({ userId, operation: "PAYOUT", idempotencyKey: key });
    if (development && funded) throw new ApiError(409, "Payout request key is ambiguous; contact support", [], "PAYOUT_OUTCOME_CONFLICT");
    const previous = development || funded;
    if (!previous) throw new ApiError(404, "Payout attempt not found", [], "NOT_FOUND");
    return previous.developmentUnfunded ? previous : createPayoutService({ repository }).getPayout({ userId, payoutId: previous.id });
  }));
  return router;
}
