import ApiError from "../../../../utils/ApiError.js";
import { beneficiaryInput } from "./beneficiaryInput.js";

function matchesBeneficiary(response, beneficiary) {
  const data = response?.result?.data;

  return (
    response?.httpStatus === 200 &&
    response.result.statuscode === "TXN" &&
    data?.beneCode === beneficiary.bene_code &&
    data.accountNumber === beneficiary.account_number &&
    data.ifscCode === beneficiary.ifsc_code &&
    data.emailId === beneficiary.email_id &&
    data.mobileNumber === beneficiary.mobile_number
  );
}

export function beneficiaryService(repository, client) {
  async function register(payerId, body) {
    const input = beneficiaryInput(body);

    try {
      client.assertConfigured();
    } catch {
      throw new ApiError(
        503,
        "Beneficiary registration is currently unavailable",
        [],
        "BENEFICIARY_SERVICE_UNAVAILABLE",
      );
    }

    const beneficiary = await repository.create(payerId, input);

    let response;

    try {
      response = await client.registerBeneficiary({
        beneCode: beneficiary.bene_code,
        beneficiaryName: beneficiary.beneficiary_name,
        accountNumber: beneficiary.account_number,
        ifscCode: beneficiary.ifsc_code,
        bankName: beneficiary.bank_name,
        mobileNumber: beneficiary.mobile_number,
        emailId: beneficiary.email_id,
        requestId: beneficiary.request_id,
      });
    } catch {
      response = null;
    }

    const confirmed =
      matchesBeneficiary(response, beneficiary) &&
      response.result.data.status === "PENDING FOR AUTH";

    if (!confirmed) {
      await repository.updateStatus(
        payerId,
        beneficiary.id,
        "PENDING",
        "UNKNOWN",
      );
    }

    return repository.findById(payerId, beneficiary.id);
  }

  async function enquire(payerId, beneficiaryId) {
    const beneficiary = await repository.findById(payerId, beneficiaryId);

    if (!beneficiary) {
      throw new ApiError(
        404,
        "Beneficiary not found",
        [],
        "BENEFICIARY_NOT_FOUND",
      );
    }

    let response;

    try {
      response = await client.enquireBeneficiary({
        beneCode: beneficiary.bene_code,
        emailId: beneficiary.email_id,
      });
    } catch {
      throw new ApiError(
        503,
        "Beneficiary status unavailable",
        [],
        "BENEFICIARY_ENQUIRY_UNAVAILABLE",
      );
    }

    if (!matchesBeneficiary(response, beneficiary)) {
      throw new ApiError(
        502,
        "Beneficiary verification unsuccessful",
        [],
        "BENEFICIARY_VERIFICATION_FAILED",
      );
    }

    const providerStatus = response.result.data.status;

    const nextStatus =
      providerStatus === "ACTIVE"
        ? "ACTIVE"
        : providerStatus === "PENDING FOR AUTH"
          ? "PENDING"
          : null;

    if (
      nextStatus &&
      ["PENDING", "UNKNOWN"].includes(beneficiary.status) &&
      beneficiary.status !== nextStatus
    ) {
      await repository.updateStatus(
        payerId,
        beneficiary.id,
        beneficiary.status,
        nextStatus,
      );
    }

    const current = await repository.findById(payerId, beneficiary.id);

    return {
      beneficiary: current,
      providerStatus,
      verifiedActive:
        providerStatus === "ACTIVE" && current?.status === "ACTIVE",
    };
  }

  return {
    register,
    enquire,
  };
}
