import ApiError from "../../../../utils/ApiError.js";
import { recipientId, recipientInput } from "./recipientInput.js";

function present(row, req) {
  if (!row) throw new ApiError(404, "Recipient not found", [], "RECIPIENT_NOT_FOUND");
  return { ...row, readOnly: Boolean(req.financialKycReason) };
}

export function recipientController(repository) {
  return {
    async register(req, payerId) {
      const input = recipientInput(req.body, true);
      const row = await repository.register(payerId, input);
      if (row.fullName !== input.fullName) {
        throw new ApiError(409, "Number already registered with a different name", [], "RECIPIENT_CONFLICT");
      }
      return present(row, req);
    },
    async lookup(req, payerId) {
      const { recipientNumber } = recipientInput(req.body);
      return present(await repository.byNumber(payerId, recipientNumber), req);
    },
    async read(req, payerId) {
      return present(await repository.byId(payerId, recipientId(req.params.recipientId)), req);
    },
  };
}
