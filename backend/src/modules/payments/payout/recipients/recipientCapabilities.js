import { dmtPreviewModes } from "../transfer/preview.repository.js";

export function createRecipientCapabilities({
  repository,
  startVerification,
  payoutProvider,
  policyForMode,
}) {
  const payoutModes = payoutProvider
    ? dmtPreviewModes.filter((mode) => {
        try {
          return Boolean(policyForMode(mode));
        } catch {
          return false;
        }
      })
    : [];

  async function withCapabilities(recipient, userId, financialKycReason) {
    if (financialKycReason) {
      const masked = ({ id, maskedAccount, bankName }) => ({
        id,
        maskedAccount,
        bankName,
      });
      return {
        recipientId: recipient.recipientId,
        verifiedBanks: recipient.verifiedBanks.map(masked),
        otherBanks: recipient.otherBanks.map(masked),
        capabilities: {
          previewModes: [],
          payoutModes: [],
          verificationAvailable: false,
          verificationRequests: "RECORD_ONLY",
          financialKycReason,
        },
      };
    }
    return {
      ...recipient,
      capabilities: {
        previewModes: dmtPreviewModes,
        payoutModes,
        verificationRequests: startVerification ? "SUBMISSION" : "RECORD_ONLY",
        verificationAvailable:
          await repository.canRequestDmtVerification(userId),
      },
    };
  }

  return withCapabilities;
}
