import ApiError from "../../../utils/ApiError.js";

export function createDmtVerificationService({ repository, startVerification }) {
  return Object.freeze({
    quoteVerificationFee(input) {
      return repository.quoteDmtVerificationFee(input);
    },
    async requestVerification(input) {
      const attempt = await repository.requestDmtVerification(
        input,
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
    async decideVerification(input) {
      const decision = await repository.decideDmtVerification(input);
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
  });
}
