import ApiError from "../../../../utils/ApiError.js";
import { getRuntimeEnvironment } from "../../../../config/env.js";
import { invalid } from "../../payment.errors.js";
import { requestBody } from "../shared/requestBody.js";

export function createBeneficiaryController({
  repository,
  withCapabilities,
  catalogue,
  startVerification,
}) {
  return {
    readVerifiedDestination(req, userId) {
      return repository.getVerifiedBankDestination({
        userId,
        recipientId: req.params.recipientId,
        beneficiaryId: req.params.beneficiaryId,
      });
    },

    async archiveBank(req, userId) {
      const { recipientId } = req.params;
      await repository.archiveUnknownBank({
        userId,
        recipientId,
        beneficiaryId: req.params.beneficiaryId,
      });
      const recipient = await repository.getDmtRecipient({
        userId,
        recipientId,
      });
      return withCapabilities(recipient, userId);
    },

    quoteVerificationFee(req, userId) {
      return repository.quoteDmtVerificationFee({
        userId,
        beneficiaryId: req.params.beneficiaryId,
      });
    },

    listBanks(req) {
      return catalogue().list(req.query);
    },

    async saveBank(req, userId) {
      const {
        recipientId,
        bankId,
        accountNumber,
        accountNumberConfirmation,
        accountHolderName,
      } = requestBody(req, [
        "recipientId",
        "bankId",
        "accountNumber",
        "accountNumberConfirmation",
        "accountHolderName",
      ]);
      const number =
        typeof accountNumber === "string" ? accountNumber.trim() : "";
      if (!/^\d{9,18}$/.test(number)) {
        throw invalid(
          "Enter a valid bank account number",
          "DMT_BANK_ACCOUNT_INVALID",
        );
      }
      if (
        typeof accountNumberConfirmation !== "string" ||
        number !== accountNumberConfirmation.trim()
      ) {
        throw invalid(
          "Account numbers do not match",
          "DMT_BANK_ACCOUNT_MISMATCH",
        );
      }
      const holder =
        typeof accountHolderName === "string"
          ? accountHolderName.normalize("NFKC").trim()
          : "";
      if (
        !holder ||
        holder.length > 120 ||
        !/^[\p{L}\p{M}][\p{L}\p{M} .’'-]*$/u.test(holder)
      ) {
        throw invalid(
          "Enter a valid account holder name",
          "DMT_BANK_HOLDER_INVALID",
        );
      }

      const selected = catalogue().requireBank(bankId);
      const bank = await repository.addBankDestination({
        userId,
        recipientId,
        details: { accountNumber: number, ifscCode: selected.ifsc },
        catalogueBank: {
          id: selected.id,
          name: selected.name,
          holder,
        },
      });
      const recipient = await repository.getDmtRecipient({
        userId,
        recipientId,
      });
      return {
        bank: { id: bank.id },
        recipient: await withCapabilities(recipient, userId),
      };
    },

    async requestVerification(req, userId) {
      if (!startVerification && getRuntimeEnvironment() === "production")
        throw new ApiError(
          503,
          "Bank verification is disabled",
          [],
          "NOT_CONFIGURED",
        );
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
      const attempt = await repository.requestDmtVerification(
        { ...requestBody(req, fields), userId },
        { recordOnly: !startVerification },
      );
      if (startVerification && attempt.status === "QUEUED") {
        await repository.processAccountVerification(attempt.attemptId);
      }
      if (startVerification && attempt.status === "SUBMITTED") {
        await repository.recoverAccountVerification(attempt.attemptId);
      }
      return { attemptId: attempt.attemptId };
    },

    async decideVerification(req, userId) {
      const decision = await repository.decideDmtVerification({
        ...requestBody(req, ["beneficiaryId", "attemptId", "decision"]),
        userId,
      });
      if (!decision) {
        throw new ApiError(
          404,
          "Saved bank verification not found",
          [],
          "NOT_FOUND",
        );
      }
      return decision;
    },
  };
}
