const diagnostics = new WeakMap();

const allowedCodes = new Set([
  "PG5_RECONCILIATION_REQUIRED",
  "PG5_CONFIGURATION_REQUIRED",
  "PG5_STATUS_SERVICE_UNCONFIRMED",
  "PG5_STATUS_SERVICE_MISMATCH",
  "PG5_STATUS_UNCONFIRMED",
  "PG5_REFERENCE_MISMATCH",
  "PG5_AMOUNT_MISMATCH",
  "PG5_INVALID_ORDER_ID",
  "PG5_INVALID_REQUEST_ID",
  "PG5_INVALID_AMOUNT",
  "PG5_INVALID_RESPONSE",
  "PG5_PROVIDER_OUTCOME_UNKNOWN",
  "PG5_ORDER_NOT_FOUND",
  "PG5_NOT_FOUND",
  "PG5_EVIDENCE_MISMATCH",
  "PG5_INITIATION_IN_PROGRESS",
  "PG5_UNAVAILABLE",
  "ER_DUP_ENTRY",
  "ER_NO_SUCH_TABLE",
  "ER_BAD_FIELD_ERROR",
  "ER_ACCESS_DENIED_ERROR",
  "ER_TABLEACCESS_DENIED_ERROR",
  "ER_PARSE_ERROR",
  "ER_LOCK_DEADLOCK",
  "ER_LOCK_WAIT_TIMEOUT",
  "ER_DATA_TOO_LONG",
  "ER_TRUNCATED_WRONG_VALUE",
  "ER_NO_REFERENCED_ROW_2",
  "ER_CHECK_CONSTRAINT_VIOLATED",
  "ER_SIGNAL_EXCEPTION",
  "ER_DATA_OUT_OF_RANGE",
  "ER_OPTION_PREVENTS_STATEMENT",
  "ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION",
  "WARN_DATA_TRUNCATED",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "PROTOCOL_CONNECTION_LOST",
]);
const providerReasons = new Set([
  "REFERENCE_REJECTED",
  "AUTH_REJECTED",
  "IP_RESTRICTION",
  "MOBILE_REJECTED",
  "EMAIL_REJECTED",
  "AMOUNT_REJECTED",
  "SERVICE_REJECTED",
  "RETURN_URL_REJECTED",
  "UNCLASSIFIED_PROVIDER_RESPONSE",
  "NON_JSON_RESPONSE",
  "TIMEOUT",
  "NETWORK_OR_REDIRECT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
]);

function diagnosticFor(error, stage) {
  const saved = diagnostics.get(error);
  if (saved) return saved;
  const code = allowedCodes.has(error?.code)
    ? error.code
    : error instanceof TypeError
      ? "PG5_TYPE_ERROR"
      : error instanceof SyntaxError
        ? "PG5_SYNTAX_ERROR"
        : "PG5_JOB_ERROR";
  const http = error?.details?.httpStatus;
  const reason = error?.details?.reason;
  return {
    stage,
    code,
    ...(stage === "provider_status" &&
    Number.isInteger(http) &&
    http >= 400 &&
    http <= 599
      ? { httpStatus: http }
      : {}),
    ...(stage === "provider_status" && providerReasons.has(reason)
      ? { providerReason: reason }
      : {}),
  };
}

// Keep the HTTP error unchanged and retain only sanitized diagnostic metadata.
function pg5Failure(error, stage, cause = error) {
  const target =
    error instanceof Error ? error : new Error("PG5 operation failed");
  diagnostics.set(target, diagnosticFor(cause, stage));
  return target;
}

function pg5WorkerDiagnostic(kind, stage, error, requestId) {
  const requestSuffix =
    typeof requestId === "string" &&
    requestId.length >= 8 &&
    /^[A-Za-z0-9._:-]{4}$/.test(requestId.slice(-4))
      ? `…${requestId.slice(-4)}`
      : undefined;
  return {
    kind,
    ...diagnosticFor(error, stage),
    ...(requestSuffix ? { requestSuffix } : {}),
  };
}

function storedPaymentDiagnostic(error) {
  return diagnostics.get(error);
}

export { pg5Failure, pg5WorkerDiagnostic, storedPaymentDiagnostic };
