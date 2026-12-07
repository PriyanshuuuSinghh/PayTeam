import bankDetailsModel from "./bankDetails.model.js";
import { encryptAccountNumber, createBankPreviewToken, readBankPreviewToken } from "./bankAccountEncryption.js";
import ApiError from "../../../utils/ApiError.js";
import httpStatus from "../../../utils/httpStatus.js";

const BANK_DETAILS_STEP = 4;

async function getBankNameByIfsc(ifscCode) {
  let response;

  try {
    const endpoint =
      `https://codein.co.in/api/v1/ifsc/${encodeURIComponent(ifscCode)}`;

    response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    logKycFailure("IFSC bank-name lookup request", error);
    throw serviceUnavailable();
  }

  let result;

  try {
    result = await response.json();
  } catch (error) {
    logKycFailure("IFSC bank-name lookup response parsing", error);
    throw serviceUnavailable();
  }

  if (response.status === 404) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Invalid IFSC code. Please check and try again.",
      [],
      "INVALID_IFSC",
    );
  }

  if (
    !response.ok ||
    typeof result?.bank !== "string" ||
    !result.bank.trim()
  ) {
    logKycFailure(
      "IFSC bank-name lookup response",
      new Error("Bank name missing or lookup unsuccessful"),
    );
    throw serviceUnavailable();
  }

  if (
    typeof result.ifsc !== "string" ||
    result.ifsc.toUpperCase() !== ifscCode.toUpperCase()
  ) {
    throw serviceUnavailable();
  }

  return result.bank.trim();
}

async function verifyBankAccountWithIdto(bankDetails) {
  const bankName = await getBankNameByIfsc(bankDetails.ifscCode);
  const clientId = process.env.IDTO_CLIENT_ID;
  const apiKey = process.env.IDTO_API_KEY;
  const baseUrl = process.env.IDTO_BASE_URL;

  if (!clientId || !apiKey || !baseUrl) {
    throw serviceUnavailable();
  }

  let response;

  try {
    const endpoint = `${baseUrl.replace(/\/+$/, "")}/v2/verify/bank_verification`;

    response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Client-ID": clientId,
        "X-API-KEY": apiKey,
      },
      body: JSON.stringify({
        account_number: bankDetails.accountNumber,
        ifsc_code: bankDetails.ifscCode,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    logKycFailure("IDTO bank verification request", error);
    throw serviceUnavailable();
  }

  let result;

  try {
    result = await response.json();
  } catch (error) {
    logKycFailure("IDTO bank verification response parsing", error);
    throw serviceUnavailable();
  }

  if (result?.error_code === "IDTO_202") {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Bank account details could not be verified. Please check the account number and IFSC.",
      [],
      "BANK_DETAILS_MISMATCH",
    );
  }

  if (!response.ok || result?.status !== "success") {
    console.error("[PayTeam KYC] IDTO bank verification failed", {
      httpStatus: response.status,
      providerStatus:
        typeof result?.status === "string" ? result.status : undefined,
      providerErrorCode:
        typeof result?.error_code === "string"
          ? result.error_code
          : undefined,
    });

    throw serviceUnavailable();
  }

  if (!result?.data?.account_holder_name) {
    logKycFailure(
      "IDTO bank verification response",
      new Error("Missing account-holder data"),
    );
    throw serviceUnavailable();
  }

  console.info("[PayTeam KYC] Bank verification completed");

return {
  accountHolderName: result.data.account_holder_name,
  bankName,
  providerReference: result.tranx_id,
  };
}

function serviceUnavailable() {
  return new ApiError(
    httpStatus.SERVICE_UNAVAILABLE,
    "KYC service is temporarily unavailable",
    [],
    "SERVICE_UNAVAILABLE",
  );
}

function logKycFailure(operation, error) {
  const details = {
    errorName: error?.name || "UnknownError",
  };

  if (typeof error?.code === "string" && /^[A-Z0-9_]+$/.test(error.code)) {
    details.code = error.code;
  }

  if (Number.isInteger(error?.errno)) {
    details.errno = error.errno;
  }

  console.error(`[PayTeam KYC] ${operation} failed`, details);
}

async function releaseConnection(connection, rollback = false) {
  if (!connection) return;

  let canRelease = true;

  if (rollback) {
    try {
      await connection.rollback();
    } catch {
      canRelease = false;
    }
  }

  if (!canRelease && typeof connection.destroy === "function") {
    connection.destroy();
  } else {
    connection.release();
  }
}

async function findBankDetailsContext(connection, userId) {
  const user = await bankDetailsModel.findActiveUserForUpdate(
    connection,
    userId,
  );

  if (!user || user.status !== "active") {
    throw new ApiError(
      httpStatus.UNAUTHORIZED,
      "Invalid or inactive user",
      [],
      "UNAUTHORIZED",
    );
  }

  const cases = await bankDetailsModel.findCasesByUserIdForUpdate(
    connection,
    userId,
  );

  if (cases.length === 0) {
    throw new ApiError(
      httpStatus.NOT_FOUND,
      "KYC case was not initialized for this user",
      [],
      "KYC_CASE_NOT_FOUND",
    );
  }

  if (cases.length > 1) {
    throw new ApiError(
      httpStatus.CONFLICT,
      "Multiple KYC cases exist for this user",
      [],
      "KYC_CASE_AMBIGUOUS",
    );
  }

  const kycCase = cases[0];

  if (kycCase.status !== "pending") {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      "Bank details cannot be updated for this KYC case",
      [],
      "KYC_CASE_NOT_EDITABLE",
    );
  }

  return { user, kycCase };
}

// Preview does not write a bank account or complete Step 4. The existing
// provider and persistence logic remain the single implementation of each.
async function findEligibleBankCase(userId) {
  let connection;
  try {
    connection = await bankDetailsModel.getConnection();
    await connection.beginTransaction();
    const { kycCase } = await findBankDetailsContext(connection, userId);
    await assertBankStepAvailable(connection, kycCase.id);
    await connection.commit();
    return kycCase.id;
  } catch (error) {
    await releaseConnection(connection, true); connection = null;
    if (error instanceof ApiError) throw error;
    throw serviceUnavailable();
  } finally { if (connection) await releaseConnection(connection); }
}

// Only an explicit operator-set outage marker permits collecting later details.
function panAllowsBank(step) {
  return step?.status === "completed" ||
    (step?.status === "failed" && step.failure_code === "PAN_DEFERRED_PROVIDER_BUSY");
}

async function assertBankStepAvailable(connection, caseId) {
  const pan = await bankDetailsModel.findKycStepForUpdate(connection, caseId, 3);
  const bank = await bankDetailsModel.findKycStepForUpdate(connection, caseId, 4);
  if (!panAllowsBank(pan) || !bank || bank.status === "completed") {
    throw new ApiError(409, "Bank verification is not available for this step", [], "KYC_PREREQUISITE_NOT_COMPLETED");
  }
}

async function previewBankDetails(userId, bankDetails) {
  const caseId = await findEligibleBankCase(userId);
  const verification = await verifyBankAccountWithIdto(bankDetails);
  // Never show a successful preview if required provider display data is missing.
  if (typeof verification.accountHolderName !== "string" || !verification.accountHolderName.trim() ||
      verification.accountHolderName.trim().length > 150 || verification.bankName.length > 150) throw serviceUnavailable();
  verification.accountHolderName = verification.accountHolderName.trim();
  const previewToken = createBankPreviewToken(userId, caseId, bankDetails, verification);
  return {
    verificationStatus: "verified", previewToken, expiresIn: 300,
    accountHolderName: verification.accountHolderName,
    bankName: verification.bankName, ifscCode: bankDetails.ifscCode,
    accountNumberLast4: bankDetails.accountNumber.slice(-4),
  };
}

async function confirmBankDetails(userId, previewToken) {
  let preview;
  try { preview = readBankPreviewToken(userId, previewToken); }
  catch { throw new ApiError(400, "Verification expired or invalid. Verify your bank account again.", [], "BANK_PREVIEW_INVALID"); }
  // No repeat provider charge. The authenticated receipt contains exactly the
  // bank details verified by the provider and the original KYC case ID.
  return persistVerifiedBankDetails(userId, preview.bankDetails, preview.verification, preview.caseId);
}

async function saveBankDetails(userId, bankDetails) {
  // Preserve existing authenticated API behavior for other callers.
  const caseId = process.env.PAYTEAM_LIVE_KYC_ENABLED === "true" ? await findEligibleBankCase(userId) : undefined;
  const verification = await verifyBankAccountWithIdto(bankDetails);
  return persistVerifiedBankDetails(userId, bankDetails, verification, caseId);
}

async function persistVerifiedBankDetails(userId, bankDetails, verification, expectedCaseId) {
  let connection;

  try {
    connection = await bankDetailsModel.getConnection();
  } catch (error) {
    logKycFailure("Bank Details database connection", error);
    throw serviceUnavailable();
  }

  try {
    await connection.beginTransaction();

    // Re-check the user's KYC case after IDTO verification.
    const { kycCase } = await findBankDetailsContext(connection, userId);

    if (expectedCaseId !== undefined) {
      if (String(kycCase.id) !== String(expectedCaseId)) {
        throw new ApiError(409, "KYC case changed. Verify your bank account again.", [], "BANK_PREVIEW_INVALID");
      }
      // The user/case row is locked in this transaction. A concurrent confirm
      // or replay cannot overwrite a previously completed Step 4.
      await assertBankStepAvailable(connection, kycCase.id);
    }

    // Require PAN verification (Step 3) before bank verification (Step 4).
    const panStep = await bankDetailsModel.findKycStepForUpdate(
      connection,
      kycCase.id,
      3,
    );

    if (!panAllowsBank(panStep)) {
      throw new ApiError(
        httpStatus.CONFLICT,
        "Complete PAN verification before submitting bank details.",
        [],
        "PAN_PREREQUISITE_NOT_COMPLETED",
      );
    }

    const existingAccount =
      await bankDetailsModel.findBankAccountByCaseIdForUpdate(
        connection,
        kycCase.id,
      );

    const encryptedAccountNumber = encryptAccountNumber(
      bankDetails.accountNumber,
    );

    const accountNumberLast4 = bankDetails.accountNumber.slice(-4);

    const verifiedDetails = {
      accountHolderName: verification.accountHolderName,
      bankName: verification.bankName,
      ifscCode: bankDetails.ifscCode,
      encryptedAccountNumber,
      accountNumberLast4,
      providerReference: verification.providerReference,
    };

    let accountId;

    if (existingAccount) {
      await bankDetailsModel.updateBankAccount(
        connection,
        existingAccount.id,
        kycCase.id,
        verifiedDetails,
      );

      accountId = existingAccount.id;
    } else {
      accountId = await bankDetailsModel.insertBankAccount(
        connection,
        kycCase.id,
        verifiedDetails,
      );
    }

    // Complete Step 4 inside the same transaction.
    const step4Completed = await bankDetailsModel.completeStep4(
      connection,
      kycCase.id,
    );

    if (!step4Completed) {
      throw new Error("KYC Step 4 completion update failed");
    }

    const stepsCompleted =
      await bankDetailsModel.updateCompletedStepsCount(
        connection,
        kycCase.id,
      );

    // Commit only after saving the account and completing Step 4.
    await connection.commit();

    return {
      id: accountId,
      accountHolderName: verification.accountHolderName,
      bankName: verification.bankName,
      ifscCode: bankDetails.ifscCode,
      accountNumberLast4,
      verificationStatus: "verified",
      stepNumber: BANK_DETAILS_STEP,
      steps_completed: stepsCompleted,
      message: "Bank account verified and details saved successfully.",
    };
  } catch (error) {
    await releaseConnection(connection, true);
    connection = null;

    if (error instanceof ApiError) {
      throw error;
    }

    // Detailed diagnostic logging for unexpected save/database errors.
    logKycFailure("Bank Details save", error);
    throw serviceUnavailable();
  } finally {
    if (connection) {
      await releaseConnection(connection);
    }
  }
}

async function getBankDetails(userId) {
  let connection;

  try {
    connection = await bankDetailsModel.getConnection();
    await connection.beginTransaction();

    const { kycCase } = await findBankDetailsContext(connection, userId);

    const account = await bankDetailsModel.findBankAccountByCaseId(
      connection,
      kycCase.id,
    );

    if (!account) {
      throw new ApiError(
        httpStatus.NOT_FOUND,
        "Bank details have not been saved",
        [],
        "BANK_DETAILS_NOT_FOUND",
      );
    }

    await connection.commit();

    return {
      accountHolderName: account.account_holder_name,
      bankName: account.bank_name,
      ifscCode: account.ifsc_code,
      accountNumberLast4: account.account_number_last4,
      verificationStatus: account.verification_status,
      verifiedAt: account.verified_at,
    };
  } catch (error) {
    if (connection) {
      await releaseConnection(connection, true);
      connection = null;
    }

    if (error instanceof ApiError) {
      throw error;
    }

    logKycFailure("Bank Details retrieval", error);
    throw serviceUnavailable();
  } finally {
    if (connection) {
      await releaseConnection(connection);
    }
  }
}

const bankDetailsService = {
  previewBankDetails,
  confirmBankDetails,
  saveBankDetails,
  getBankDetails,
};

export { previewBankDetails, confirmBankDetails, saveBankDetails, getBankDetails };

export default bankDetailsService;
