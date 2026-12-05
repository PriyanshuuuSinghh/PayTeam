import { Router } from "express";
import { requireCurrentUser } from "../../../middlewares/auth.middleware.js";
import ApiError from "../../../utils/ApiError.js";
import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import { createMysqlPaymentRepository } from "../mysqlPayment.repository.js";
import { invalid } from "../payment.errors.js";
import { getBankCatalogue } from "./bankCatalogue.js";
import { dmtPreviewModes } from "./dmtCustomer.js";
import { approvedDmtIdtoExecution } from "./dmtIdtoAdapter.js";

function body(req, keys) {
  const value = req.body;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw invalid("Unexpected DMT request fields");
  }
  return value;
}

export function createDmtCustomerRouter({
  repository = createMysqlPaymentRepository(undefined, { accountVerificationExecution: approvedDmtIdtoExecution }),
  catalogue = getBankCatalogue,
  startVerification = Boolean(approvedDmtIdtoExecution),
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
  const withCapabilities = async (recipient, userId) => ({ ...recipient, capabilities: {
    previewModes: dmtPreviewModes,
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
    const attempt = await repository.requestDmtVerification({ ...body(req, ["beneficiaryId"]), userId },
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
  return router;
}
