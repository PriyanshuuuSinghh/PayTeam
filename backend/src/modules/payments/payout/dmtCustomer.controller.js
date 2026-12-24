import { createRecipientController } from "./recipients/recipient.controller.js";
import { createRecipientCapabilities } from "./recipients/recipientCapabilities.js";
import { createBeneficiaryController } from "./beneficiaries/beneficiary.controller.js";
import { createTransferController } from "./transfer/transfer.controller.js";
import { createDmtTransferService } from "./transfer/transfer.service.js";

export function createDmtCustomerController({
  repository,
  catalogue,
  startVerification,
  payoutRepositoryForMode,
  payoutProvider,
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

  const withCapabilities = createRecipientCapabilities({
    repository,
    startVerification,
    payoutProvider,
    policyForMode,
  });
  return Object.freeze({
    ...createRecipientController({ repository, withCapabilities }),
    ...createBeneficiaryController({
      repository,
      withCapabilities,
      catalogue,
      startVerification,
    }),
    ...createTransferController({
      service: createDmtTransferService({
        repository,
        payoutRepositoryForMode,
        payoutProvider,
        policyForMode,
      }),
    }),
  });
}
