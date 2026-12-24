import { requestBody } from "../shared/requestBody.js";

export function createTransferController({ service }) {
  return {
    previewPayout(req, userId) {
      return service.previewPayout({
        ...requestBody(req, ["recipientId", "beneficiaryId", "amount", "mode"]),
        userId,
      });
    },

    async payPayout(req, userId) {
      const {
        previewId,
        fingerprint,
        mode,
        recipientNumber,
        emailId,
        latitude,
        longitude,
      } = requestBody(req, [
        "previewId",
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
