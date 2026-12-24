import { requestBody } from "../shared/requestBody.js";

export function createTransferController({ service }) {
  // Existing clients call review and quote before pay. Both validate the
  // original preview without issuing a second, independently payable record.
  function review(req, userId, wallet) {
    const fields = ["recipientId", "beneficiaryId", "amount", "mode", "id", "fingerprint"];
    if (wallet) fields.push("fundingMode");
    const { id, fingerprint, fundingMode, ...terms } = requestBody(req, fields);
    return service.reviewPayout({ ...terms, userId }, { id, fingerprint }, wallet, fundingMode);
  }

  return {
    reviewPayout: (req, userId) => review(req, userId, false),
    reviewWalletPayout: (req, userId) => review(req, userId, true),
    previewPayout(req, userId) {
      return service.previewPayout({
        ...requestBody(req, ["recipientId", "beneficiaryId", "amount", "mode"]),
        userId,
      });
    },

    async payPayout(req, userId) {
      const reference = Object.hasOwn(req.body ?? {}, "quoteId") ? "quoteId" : "previewId";
      const {
        [reference]: previewId,
        fingerprint,
        mode,
        recipientNumber,
        emailId,
        latitude,
        longitude,
      } = requestBody(req, [
        reference,
        "fingerprint",
        "mode",
        "recipientNumber",
        "emailId",
        "latitude",
        "longitude",
      ]);
      return service.payPayout({
        userId,
        previewId,
        fingerprint,
        mode,
        recipientNumber,
        emailId,
        latitude,
        longitude,
        idempotencyKey: req.get("Idempotency-Key"),
      });
    },
    readPayoutAttempt(req, userId) {
      return service.readPayoutAttempt({
        userId,
        key: req.params.idempotencyKey,
      });
    },
  };
}
