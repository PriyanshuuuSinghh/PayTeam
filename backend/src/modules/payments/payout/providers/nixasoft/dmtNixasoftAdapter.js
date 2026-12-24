import { isVerifiedHolderName } from "../../beneficiaries/verification/accountVerificationProvider.js";

const endpoint = "https://api.nixasoft.in/api/verification";
const maskedSuffix = (value) =>
  typeof value === "string" ? /^(?:[xX*]+)(\d{4})$/.exec(value)?.[1] : null;

// NixaSoft returns the account number masked. Bind the synchronous response to
// this request by checking its account suffix and the exact submitted IFSC.
export function createDmtNixasoftAdapter({
  token,
  fetchImpl = globalThis.fetch,
  evidenceTtlSeconds,
  timeoutMs = 15000,
  diagnostics = false,
}) {
  if (
    typeof token !== "string" ||
    !token.trim() ||
    /[\r\n]/.test(token) ||
    typeof fetchImpl !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 30000 ||
    !Number.isSafeInteger(evidenceTtlSeconds) ||
    evidenceTtlSeconds < 1 ||
    evidenceTtlSeconds > 2147483647
  ) {
    throw new Error("NixaSoft DMT verification configuration is invalid");
  }
  const unknown = (command) => ({
    requestId: command.requestId,
    destinationFingerprint: command.destinationFingerprint,
    status: "UNKNOWN",
    providerReference: null,
  });
  return Object.freeze({
    async submit(command) {
      const startedAt = Date.now();
      const report = (reason, details = {}) => {
        if (!diagnostics) return;
        console.info("[DMT verification]", {
          requestId: command.requestId,
          reason,
          elapsedMs: Date.now() - startedAt,
          ...details,
        });
      };
      const reject = (reason, details) => {
        report(reason, details);
        return unknown(command);
      };
      const form = new FormData();
      form.set("type", "bankverification");
      form.set("accountNumber", command.accountNumber);
      form.set("ifscCode", command.ifscCode);
      form.set("requestId", command.requestId);
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { apiToken: token, Accept: "application/json" },
          body: form,
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        });
      } catch (error) {
        report("TRANSPORT_ERROR");
        throw error;
      }
      const httpStatus = response.status;
      if (!response.ok) return reject("HTTP_ERROR", { httpStatus });
      let result;
      try {
        result = await response.json();
      } catch {
        return reject("INVALID_JSON", { httpStatus });
      }
      const data = result?.data;
      const ifscMatches = data?.account_ifsc === command.ifscCode;
      const accountMatches =
        maskedSuffix(data?.account_number) === command.accountNumber.slice(-4);
      const sameDestination = ifscMatches && accountMatches;
      // Only fixed field names, types and match flags; never provider values.
      const fieldType = (value) =>
        value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
      const details = {
        httpStatus,
        fields: {
          data: fieldType(data),
          statuscode: fieldType(result?.statuscode),
          status: fieldType(result?.status),
          code: fieldType(result?.code),
          account_number: fieldType(data?.account_number),
          account_ifsc: fieldType(data?.account_ifsc),
          is_valid: fieldType(data?.is_valid),
          npci_error_code: fieldType(data?.npci_error_code),
          failure_reason: fieldType(data?.failure_reason),
          account_holder_name: fieldType(data?.account_holder_name),
        },
        ifscMatches,
        accountMatches,
      };
      if (!sameDestination)
        return reject(
          data == null ? "MISSING_DATA" : "DESTINATION_MISMATCH",
          details,
        );
      const providerReference = `NIXASOFT:${command.requestId}`;
      if (data?.is_valid === false) {
        report("FAILED", details);
        return { ...unknown(command), status: "FAILED", providerReference };
      }
      const holder =
        typeof data?.account_holder_name === "string"
          ? data.account_holder_name.trim()
          : "";
      if (
        data?.is_valid !== true ||
        data?.npci_error_code !== "00" ||
        data?.failure_reason != null ||
        !isVerifiedHolderName(holder)
      )
        return reject("INVALID_VERIFICATION_EVIDENCE", {
          ...details,
          isValid: data?.is_valid === true,
          npciSuccess: data?.npci_error_code === "00",
          noFailureReason: data?.failure_reason == null,
          holderValid: isVerifiedHolderName(holder),
        });
      report("VERIFIED", details);
      return {
        ...unknown(command),
        status: "VERIFIED",
        providerReference,
        evidenceReference: providerReference,
        accountHolderName: holder,
        validUntil: new Date(
          Date.now() + evidenceTtlSeconds * 1000,
        ).toISOString(),
      };
    },
    // No authenticated status enquiry contract has been established. Never
    // resubmit an uncertain request simply because its HTTP response timed out.
    status: (command) => unknown(command),
  });
}

export function configuredDmtNixasoftExecution(
  env = process.env,
  fetchImpl = globalThis.fetch,
) {
  if (env.NIXASOFT_DMT_VERIFICATION_ENABLED !== "true") return null;
  const token = env.NIXASOFT_DMT_VERIFICATION_API_TOKEN?.trim();
  const evidenceTtlSeconds = Number(
    env.NIXASOFT_DMT_VERIFICATION_EVIDENCE_TTL_SECONDS,
  );
  const timeoutMs = Number(env.NIXASOFT_DMT_VERIFICATION_TIMEOUT_MS || 15000);
  return Object.freeze({
    adapter: createDmtNixasoftAdapter({
      token,
      fetchImpl,
      evidenceTtlSeconds,
      timeoutMs,
      diagnostics:
        env.APP_ENV === "development" &&
        (!env.NODE_ENV || env.NODE_ENV === "development"),
    }),
    eligible: (terms) => Boolean(terms.catalogueBankId),
    timeoutMs: Math.min(timeoutMs + 1000, 30000),
  });
}

export const approvedDmtNixasoftExecution = configuredDmtNixasoftExecution();
