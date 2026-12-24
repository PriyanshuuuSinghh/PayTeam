import { createDmtRecipientRepository } from "./recipients/recipient.repository.js";
import { createDmtBeneficiaryRepository } from "./beneficiaries/beneficiary.repository.js";
import { createDmtPreviewRepository } from "./transfer/preview.repository.js";

export {
  dmtPreviewModes,
  DMT_PREPARATION,
} from "./transfer/preview.repository.js";

export function createDmtCustomerRepository({ transaction }) {
  return {
    ...createDmtRecipientRepository({ transaction }),
    ...createDmtBeneficiaryRepository({ transaction }),
    ...createDmtPreviewRepository({ transaction }),
  };
}
