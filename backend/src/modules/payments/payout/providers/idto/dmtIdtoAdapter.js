import {
  hasIdtoBankSuccessEnvelope,
  requestIdtoBankVerification,
} from "../../../../kyc/bank-details/idtoBankClient.js";
import { isVerifiedHolderName } from "../../beneficiaries/verification/accountVerificationProvider.js";

const reference = /^[A-Za-z0-9._:/-]{1,123}$/;

// Compose only after IDTO confirms the merchant's DMT scope and the accepted
// global IFSC and account_status contract. There is no live composition today.
export function createDmtIdtoAdapter({
  request = requestIdtoBankVerification,
  verifiedAccountStatus,
  evidenceTtlSeconds,
  confirmsSubmittedDestination,
}) {
  if (
    typeof verifiedAccountStatus !== "string" ||
    !verifiedAccountStatus.trim() ||
    typeof confirmsSubmittedDestination !== "function" ||
    !Number.isSafeInteger(evidenceTtlSeconds) ||
    evidenceTtlSeconds < 1 ||
    evidenceTtlSeconds > 2147483647
  ) {
    throw new Error("IDTO DMT evidence policy is not configured");
  }
  const unknown = (command, providerReference = null) => ({
    requestId: command.requestId,
    destinationFingerprint: command.destinationFingerprint,
    status: "UNKNOWN",
    providerReference,
  });
  return {
    async submit(command) {
      const response = await request(command);
      const { status, result } = response;
      const completed = status === 200 && hasIdtoBankSuccessEnvelope(response);
      const ref =
        typeof result?.tranx_id === "string" && reference.test(result.tranx_id)
          ? result.tranx_id
          : null;
      const outcome = unknown(command, ref);
      if (
        completed &&
        result.error_code === "IDTO_202" &&
        result.data === null &&
        ref
      )
        return { ...outcome, status: "FAILED" };
      const data = result?.data;
      const suffix =
        typeof data?.account_number === "string" &&
        /^(?:[xX*]+)?(\d{4})$/.exec(data.account_number)?.[1];
      const holder =
        typeof data?.account_holder_name === "string"
          ? data.account_holder_name.trim()
          : "";
      if (
        !completed ||
        result.error_code !== null ||
        !ref ||
        data?.account_status !== verifiedAccountStatus ||
        suffix !== command.accountNumber.slice(-4) ||
        data.account_ifsc !== command.ifscCode ||
        data.failure_reason ||
        !isVerifiedHolderName(holder) ||
        confirmsSubmittedDestination(command, response) !== true
      )
        return outcome;
      return {
        ...outcome,
        status: "VERIFIED",
        accountHolderName: holder,
        evidenceReference: `IDTO:${ref}`,
        validUntil: new Date(
          Date.now() + evidenceTtlSeconds * 1000,
        ).toISOString(),
      };
    },
    // The documented async retrieval endpoint does not list bank verification.
    status(command) {
      return unknown(command, command.providerReference);
    },
  };
}

// Populate only from a reviewed merchant contract covering third-party accounts,
// catalogue IFSCs, exact submission binding, success status and evidence lifetime.
const approvedMerchantContract = null;

export function createDmtIdtoExecution(
  contract,
  request = requestIdtoBankVerification,
) {
  if (!contract) return null;
  return Object.freeze({
    adapter: createDmtIdtoAdapter({ ...contract, request }),
    eligible: (terms) => Boolean(terms.catalogueBankId),
    timeoutMs: 16000, // The shared IDTO transport aborts after 15 seconds.
  });
}

function executionForMerchant(contract, config) {
  if (
    !contract ||
    !config.IDTO_API_KEY ||
    !config.IDTO_CLIENT_ID ||
    contract.clientId !== config.IDTO_CLIENT_ID ||
    config.IDTO_BASE_URL?.replace(/\/+$/, "") !== "https://prod.idto.ai"
  )
    return null;
  const credentials = {
    IDTO_CLIENT_ID: config.IDTO_CLIENT_ID,
    IDTO_API_KEY: config.IDTO_API_KEY,
    IDTO_BASE_URL: config.IDTO_BASE_URL,
  };
  return createDmtIdtoExecution(contract, (command) =>
    requestIdtoBankVerification(command, { config: credentials }),
  );
}

export const approvedDmtIdtoExecution = executionForMerchant(
  approvedMerchantContract,
  process.env,
);
