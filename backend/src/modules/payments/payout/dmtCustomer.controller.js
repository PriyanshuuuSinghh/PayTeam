import ApiError from "../../../utils/ApiError.js";
import { invalid } from "../payment.errors.js";
import { dmtPreviewModes } from "./dmtCustomer.js";
import { createPayoutService } from "./payout.service.js";
import { dispatchDmtPayout } from "./dmtPayoutExecution.js";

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

function invalidAvailability() {
  throw new ApiError(
    503,
    "Approved DMT payout limits or mode are unavailable",
    [],
    "PAYOUT_POLICY_BLOCKED",
  );
}

export function createDmtCustomerController({
  repository,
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

  const payoutService = createPayoutService({ repository });
  const payoutModes = payoutProvider
    ? dmtPreviewModes.filter((mode) => {
        try {
          return Boolean(policyForMode(mode));
        } catch {
          return false;
        }
      })
    : [];

  async function withCapabilities(recipient, userId) {
    return {
      ...recipient,
      capabilities: {
        previewModes: dmtPreviewModes,
        payoutModes,
        ...(developmentPayoutService ? { developmentUnfunded: true } : {}),
        verificationRequests: startVerification ? "SUBMISSION" : "RECORD_ONLY",
        verificationAvailable:
          await repository.canRequestDmtVerification(userId),
      },
    };
  }

  function payoutRepository(mode) {
    if (!payoutProvider) {
      throw new ApiError(503, "DMT payouts are disabled", [], "NOT_CONFIGURED");
    }
    try {
      policyForMode(mode);
    } catch {
      invalidAvailability();
    }
    return payoutRepositoryForMode(mode);
  }

  return Object.freeze({
    async lookupRecipient(req, userId) {
      const details = requestBody(req, ["recipientNumber"]);
      const recipient = await repository.getDmtRecipient({
        ...details,
        userId,
      });
      return withCapabilities(recipient, userId);
    },

    async registerRecipient(req, userId) {
      const details = requestBody(req, [
        "recipientNumber",
        "fullName",
        "city",
        "dateOfBirth",
      ]);
      const recipientId = await repository.registerDmtRecipient({
        ...details,
        userId,
      });
      const recipient = await repository.getDmtRecipient({
        recipientId,
        userId,
      });
      return withCapabilities(recipient, userId);
    },

    async readRecipient(req, userId) {
      const recipient = await repository.getDmtRecipient({
        recipientId: req.params.recipientId,
        userId,
      });
      return withCapabilities(recipient, userId);
    },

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

    previewPayout(req, userId) {
      return repository.previewDmtPayout({
        ...requestBody(req, ["recipientId", "beneficiaryId", "amount", "mode"]),
        userId,
      });
    },

    reviewPayout(req, userId) {
      const { id, fingerprint, ...terms } = requestBody(req, [
        "id",
        "fingerprint",
        "recipientId",
        "beneficiaryId",
        "amount",
        "mode",
      ]);
      return repository.previewDmtPayout(
        { ...terms, userId },
        { id, fingerprint },
      );
    },

    async issuePayoutQuote(req, userId) {
      const {
        id,
        fingerprint,
        recipientId,
        beneficiaryId,
        amount,
        mode,
        fundingMode = "WALLET",
      } = requestBody(req, [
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
      if (fundingMode !== "WALLET" && fundingMode !== "DEVELOPMENT_TEST") {
        throw invalid("Choose a valid payout funding mode");
      }
      if (fundingMode === "DEVELOPMENT_TEST" && !developmentPayoutService) {
        throw new ApiError(
          403,
          "Development provider testing is unavailable",
          [],
          "PAYOUT_POLICY_BLOCKED",
        );
      }
      const repo = payoutRepository(mode);
      const preview = await repository.previewDmtPayout(
        { userId, recipientId, beneficiaryId, amount, mode },
        { id, fingerprint },
      );
      const quote = await repo.issuePayoutQuote({
        userId,
        beneficiaryId,
        principalPaise: preview.enteredAmountPaise,
        fundingMode,
      });
      if (
        quote.fundingMode !== fundingMode ||
        quote.principalPaise !== preview.transferAmountPaise ||
        quote.verificationEvidenceId !== preview.verificationEvidenceId ||
        quote.recipientId !== recipientId ||
        quote.transferMode !== mode ||
        BigInt(quote.feePaise) !==
          BigInt(preview.slabChargePaise) +
            BigInt(preview.instantChargePaise) ||
        quote.taxPaise !== "0" ||
        quote.discountPaise !== "0" ||
        quote.enteredAmountPaise !== preview.enteredAmountPaise ||
        quote.totalDebitPaise !== preview.enteredAmountPaise ||
        BigInt(quote.totalDebitPaise) !==
          BigInt(quote.principalPaise) + BigInt(quote.feePaise)
      ) {
        throw new ApiError(
          409,
          "Payout terms changed; review again",
          [],
          "DMT_PREVIEW_CHANGED",
        );
      }
      return quote;
    },

    async payPayout(req, userId) {
      const {
        quoteId,
        fingerprint,
        mode,
        recipientNumber,
        emailId,
        latitude,
        longitude,
      } = requestBody(req, [
        "quoteId",
        "fingerprint",
        "mode",
        "recipientNumber",
        "emailId",
        "latitude",
        "longitude",
      ]);
      const repo = payoutRepository(mode);
      const idempotencyKey = req.get("Idempotency-Key");
      const fundingMode = await repo.payoutQuoteFundingMode({
        userId,
        quoteId,
      });
      if (!fundingMode) {
        throw new ApiError(404, "Payout quote not found", [], "NOT_FOUND");
      }
      const dispatchDetails = {
        mobileNumber: recipientNumber,
        emailId,
        latitude,
        longitude,
      };
      if (fundingMode === "DEVELOPMENT_TEST") {
        if (!developmentPayoutService) {
          throw new ApiError(
            403,
            "Development provider testing is unavailable",
            [],
            "PAYOUT_POLICY_BLOCKED",
          );
        }
        return developmentPayoutService.confirm({
          userId,
          quoteId,
          fingerprint,
          idempotencyKey,
          mode,
          dispatchDetails,
        });
      }
      if (fundingMode !== "WALLET") {
        throw invalid("Invalid payout funding mode");
      }
      const result = await repo.confirmPayoutQuote({
        userId,
        quoteId,
        fingerprint,
        idempotencyKey,
        dispatchDetails,
      });
      if (result.created) {
        await dispatchDmtPayout(
          repo,
          payoutProvider,
          result.transaction.request_id,
        );
      }
      return createPayoutService({ repository: repo }).getPayout({
        userId,
        payoutId: result.transaction.id,
      });
    },

    readPayout(req, userId) {
      return payoutService.getPayout({ userId, payoutId: req.params.payoutId });
    },

    readDevelopmentPayout(req, userId) {
      if (!developmentPayoutService) {
        throw new ApiError(404, "Payout not found", [], "NOT_FOUND");
      }
      return developmentPayoutService.read({
        userId,
        payoutId: req.params.payoutId,
      });
    },

    async readPayoutAttempt(req, userId) {
      const key = req.params.idempotencyKey;
      const development =
        developmentPayoutService &&
        (await developmentPayoutService.readByKey({
          userId,
          idempotencyKey: key,
        }));
      const funded = await repository.findIdempotentPayout({
        userId,
        operation: "PAYOUT",
        idempotencyKey: key,
      });
      if (development && funded) {
        throw new ApiError(
          409,
          "Payout request key is ambiguous; contact support",
          [],
          "PAYOUT_OUTCOME_CONFLICT",
        );
      }
      const previous = development || funded;
      if (!previous) {
        throw new ApiError(404, "Payout attempt not found", [], "NOT_FOUND");
      }
      return previous.developmentUnfunded
        ? previous
        : payoutService.getPayout({
            userId,
            payoutId: previous.id,
          });
    },
  });
}
