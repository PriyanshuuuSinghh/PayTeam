// NixaSoft payout initiation. This adapter never retries: after a request may
// have left the process, an uncertain outcome must be reconciled by requestId.
const ENDPOINT = "https://api.nixasoft.in/api/v2/service/payout";
const MODES = new Set(["IMPS", "NEFT", "RTGS"]);

function validCoordinate(value, minimum, maximum) {
  return (
    typeof value === "string" &&
    /^-?\d{1,3}(?:\.\d{1,8})?$/.test(value) &&
    Number(value) >= minimum &&
    Number(value) <= maximum
  );
}

function requestBody(command) {
  if (!command || typeof command !== "object" || Array.isArray(command))
    throw new Error("Invalid payout command");
  const {
    amount,
    mobileNumber,
    requestId,
    accountNumber,
    ifscCode,
    beneficiaryName,
    bankName,
    transferMode,
    emailId,
    latitude,
    longitude,
  } = command;
  if (
    typeof amount !== "string" ||
    !/^[1-9]\d{0,11}\.\d{2}$/.test(amount) ||
    typeof mobileNumber !== "string" ||
    !/^[6-9]\d{9}$/.test(mobileNumber) ||
    typeof requestId !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(requestId) ||
    typeof accountNumber !== "string" ||
    !/^\d{9,18}$/.test(accountNumber) ||
    typeof ifscCode !== "string" ||
    !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode) ||
    typeof beneficiaryName !== "string" ||
    !beneficiaryName.trim() ||
    beneficiaryName.length > 120 ||
    typeof bankName !== "string" ||
    !bankName.trim() ||
    bankName.length > 120 ||
    !MODES.has(transferMode) ||
    typeof emailId !== "string" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailId) ||
    emailId.length > 254 ||
    !validCoordinate(latitude, -90, 90) ||
    !validCoordinate(longitude, -180, 180)
  ) {
    throw new Error("Incomplete or invalid NixaSoft payout command");
  }
  return {
    amount,
    mobileNumber,
    requestId,
    accountNumber,
    ifscCode,
    beneficiaryName: beneficiaryName.trim(),
    bankName: bankName.trim(),
    transferMode,
    emailId,
    latitude,
    longitude,
  };
}

function parseOutcome(value, sent) {
  const data = value?.data;
  const unknown = { status: "UNKNOWN", requestId: sent.requestId };
  const accountMatches =
    data?.accountNumber === sent.accountNumber ||
    (typeof data?.accountNumber === "string" &&
      /^[*xX]+\d{4}$/.test(data.accountNumber) &&
      data.accountNumber.slice(-4) === sent.accountNumber.slice(-4));
  if (
    !data ||
    typeof data !== "object" ||
    data.requestId !== sent.requestId ||
    data.amount !== sent.amount ||
    !accountMatches ||
    data.ifscCode !== sent.ifscCode
  )
    return unknown;
  const providerReference =
    typeof data.apiTxnId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(data.apiTxnId)
      ? data.apiTxnId
      : null;
  if (!providerReference) return unknown;
  if (value.statuscode === "TXP")
    return { ...unknown, status: "PENDING", providerReference };
  if (value.statuscode === "TXF" && (data.utr == null || data.utr === ""))
    return { ...unknown, status: "FAILED", providerReference };
  // A claimed success without a UTR needs independent reconciliation.
  if (
    value.statuscode === "TXN" &&
    typeof data.utr === "string" &&
    /^[A-Za-z0-9_-]{4,64}$/.test(data.utr)
  ) {
    return { ...unknown, status: "SUCCESS", providerReference, utr: data.utr };
  }
  return unknown;
}

// Shape validation is not sender authentication. Call this only after the
// callback's origin has been independently authenticated by the HTTP layer.
export function parseAuthenticatedPayoutCallback(value, expected) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.type !== "payout" ||
    !expected ||
    typeof expected.requestId !== "string" ||
    value.requestId !== expected.requestId ||
    typeof expected.amount !== "string" ||
    value.amount !== expected.amount ||
    !["SUCCESS", "FAILED", "PENDING"].includes(value.status)
  ) {
    throw new Error("Payout callback does not match a recorded payout");
  }
  if (
    value.orderId != null &&
    (typeof value.orderId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(value.orderId))
  ) {
    throw new Error("Payout callback order ID is invalid");
  }
  const event = {
    requestId: expected.requestId,
    status: value.status,
    amount: expected.amount,
    ...(value.orderId ? { orderId: value.orderId } : {}),
  };
  if (value.status !== "SUCCESS") return event;
  if (
    typeof value.utr !== "string" ||
    !/^[A-Za-z0-9_-]{4,64}$/.test(value.utr)
  ) {
    throw new Error("Successful payout callback lacks a valid UTR");
  }
  return { ...event, utr: value.utr };
}

export function createDmtNixasoftPayout({
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
}) {
  if (
    typeof token !== "string" ||
    !token.trim() ||
    /[\r\n]/.test(token) ||
    typeof fetchImpl !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 30000
  ) {
    throw new Error("Invalid NixaSoft payout configuration");
  }
  return Object.freeze({
    async initiate(command) {
      const sent = requestBody(command);
      const unknown = { status: "UNKNOWN", requestId: sent.requestId };

      let response;
      try {
        response = await fetchImpl(ENDPOINT, {
          method: "POST",
          headers: {
            apiToken: token,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(sent),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error",
        });
      } catch {
        console.error("[nixasoft payout] transport failure");
        return unknown;
      }

      if (!response.ok) {
        console.error("[nixasoft payout] HTTP failure", response.status);
        return unknown;
      }

      try {
        const outcome = parseOutcome(JSON.parse(await response.text()), sent);
        if (outcome.status === "UNKNOWN") {
          console.error(
            "[nixasoft payout] response did not match the request (requestId/amount/ifsc/account/apiTxnId)",
          );
        }
        return outcome;
      } catch {
        console.error("[nixasoft payout] unreadable response");
        return unknown;
      }
    },
  });
}

export function reportAmount(value) {
  if (typeof value !== "string" || !/^[1-9]\d{0,11}(?:\.\d{1,2})?$/.test(value))
    return null;
  const [whole, fraction = ""] = value.split(".");
  return whole + "." + fraction.padEnd(2, "0");
}

export function configuredDmtStatusCheck(env, fetchImpl = globalThis.fetch) {
  if (env.NIXASOFT_DMT_STATUS_CHECK_ENABLED !== "true") return null;
  const token = env.NIXASOFT_DMT_PAYOUT_API_TOKEN;
  const auth = env.NIXASOFT_DMT_STATUS_AUTH_TOKEN;
  const timeout = Number(env.NIXASOFT_DMT_PAYOUT_TIMEOUT_MS || 15000);
  if (
    ![token, auth].every((v) => typeof v === "string" && /^[!-~]+$/.test(v)) ||
    !Number.isSafeInteger(timeout) ||
    timeout < 1000 ||
    timeout > 30000 ||
    typeof fetchImpl !== "function"
  )
    throw new Error("Invalid DMT report-status configuration");

  return async ({ requestId, amount, providerReference }) => {
    // Only a direct authenticated report can resolve a notification.
    let report;
    try {
      const response = await fetchImpl(
        "https://api.nixasoft.in/api/payout/report-status",
        {
          method: "POST",
          headers: {
            apiToken: token,
            Authorization: "Basic " + auth,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ requestId }),
          signal: AbortSignal.timeout(timeout),
          redirect: "error",
        },
      );
      if (!response.ok) return null;
      report = await response.json();
    } catch {
      return null;
    }
    const data = report?.data;
    if (
      !data ||
      data.requestId !== requestId ||
      reportAmount(data.amount) !== amount ||
      typeof data.apiTxnId !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(data.apiTxnId) ||
      (providerReference && data.apiTxnId !== providerReference)
    )
      return null;
    const evidence = { requestId, providerReference: data.apiTxnId };
    if (
      report.statuscode === "TXN" &&
      typeof data.utr === "string" &&
      /^[A-Za-z0-9_-]{4,64}$/.test(data.utr)
    )
      return { ...evidence, status: "SUCCESS", utr: data.utr };
    if (report.statuscode === "TXF" && data.utr === "")
      return { ...evidence, status: "FAILED" };
    return null;
  };
}
