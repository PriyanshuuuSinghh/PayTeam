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
  if (value.statuscode === "TXF")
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
      let sent;
      try {
        sent = requestBody(command);
      } catch (e) {
        console.error(
          "[nixasoft payout] invalid command, not sent:",
          e.message,
        );
        throw e;
      }
      const unknown = { status: "UNKNOWN", requestId: sent.requestId };

      // DEV LOG: request body (account number masked, token never logged)
      console.error(
        "[nixasoft payout] REQUEST",
        ENDPOINT,
        JSON.stringify({
          ...sent,
          accountNumber: "…" + sent.accountNumber.slice(-4),
        }),
      );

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
      } catch (e) {
        console.error("[nixasoft payout] NETWORK ERROR:", e.name, e.message);
        return unknown;
      }

      // DEV LOG: raw response from the provider
      const text = await response.text();
      console.error(
        "[nixasoft payout] RESPONSE HTTP",
        response.status,
        text.slice(0, 1500),
      );
      if (!response.ok) return unknown;

      try {
        const outcome = parseOutcome(JSON.parse(text), sent);
        if (outcome.status === "UNKNOWN") {
          console.error(
            "[nixasoft payout] response did not match the request (requestId/amount/ifsc/account/apiTxnId)",
          );
        }
        return outcome;
      } catch (e) {
        console.error("[nixasoft payout] unreadable response:", e.message);
        return unknown;
      }
    },
  });
}
