import { invalid } from "../payment.errors.js";
import { dmtPreviewModes } from "./dmtCustomer.js";

export function createDmtRecipientService({ repository, catalogue, payoutProvider, policyForMode,
  developmentPayoutService, startVerification }) {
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

  async function getRecipient(input) {
    return withCapabilities(await repository.getDmtRecipient(input), input.userId);
  }

  return Object.freeze({
    getRecipient,
    async registerRecipient(input) {
      const recipientId = await repository.registerDmtRecipient(input);
      return getRecipient({ recipientId, userId: input.userId });
    },
    readVerifiedDestination(input) {
      return repository.getVerifiedBankDestination(input);
    },
    async archiveBank(input) {
      await repository.archiveUnknownBank(input);
      return getRecipient({ userId: input.userId, recipientId: input.recipientId });
    },
    listBanks(query) {
      return catalogue().list(query);
    },
    async saveBank({ userId, recipientId, bankId, accountNumber, accountNumberConfirmation, accountHolderName }) {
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
  });
}
