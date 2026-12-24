import { requestBody } from "../shared/requestBody.js";

export function createRecipientController({ repository, withCapabilities }) {
  return {
    async lookupRecipient(req, userId) {
      const details = requestBody(req, ["recipientNumber"]);
      const recipient = await repository.getDmtRecipient({
        ...details,
        userId,
        ...(req.financialKycReason && { readOnly: true }),
      });
      return withCapabilities(recipient, userId, req.financialKycReason);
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
        ...(req.financialKycReason && { readOnly: true }),
      });
      return withCapabilities(recipient, userId, req.financialKycReason);
    },
  };
}
