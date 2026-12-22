import ApiError from "../../../../utils/ApiError.js";
import { recipientId } from "./recipientInput.js";

function serializeBeneficiary(row) {
  return {
    id: String(row.id),
    recipientId: String(row.recipient_id),
    beneCode: row.bene_code,
    beneficiaryName: row.beneficiary_name,
    accountNumber: row.account_number,
    ifscCode: row.ifsc_code,
    bankName: row.bank_name,
    emailId: row.email_id,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function beneficiaryController(repository, service) {
  async function register(req, payerId) {
    const beneficiary = await service.register(payerId, req.body);

    return serializeBeneficiary(beneficiary);
  }

  async function read(req, payerId) {
    const id = recipientId(req.params.beneficiaryId);

    const beneficiary = await repository.findById(payerId, id);

    if (!beneficiary) {
      throw new ApiError(
        404,
        "Beneficiary not found",
        [],
        "BENEFICIARY_NOT_FOUND",
      );
    }

    return serializeBeneficiary(beneficiary);
  }

  async function list(req, payerId) {
    const id = recipientId(req.params.recipientId);

    const recipient = await repository.findRecipient(payerId, id);

    if (!recipient) {
      throw new ApiError(404, "Recipient not found", [], "RECIPIENT_NOT_FOUND");
    }

    const beneficiaries = await repository.listByRecipient(payerId, id);

    return beneficiaries.map(serializeBeneficiary);
  }

  async function enquire(req, payerId) {
    const id = recipientId(req.params.beneficiaryId);

    const result = await service.enquire(payerId, id);

    return {
      beneficiary: serializeBeneficiary(result.beneficiary),
      providerStatus: result.providerStatus,
      verifiedActive: result.verifiedActive,
    };
  }

  return {
    register,
    read,
    list,
    enquire,
  };
}
