// Shared NIXA pay-in transport and strict response validation.
// No database writes, automatic retries, callback routes, or wallet settlement.
const BASE = "https://api.nixasoft.in/api/service";
const STATUSES = new Set(["SUCCESS", "FAILED", "PENDING"]);

const makeProviderError = (profile) => (code, details) =>
  new profile.ErrorType(`${profile.prefix}_${code}`, details);

function createValidation(makeError) {
  const fail = (code) => {
    throw makeError(code);
  };
  function record(value, code) {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
    return value;
  }
  function text(value, max, code) {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > max ||
      /[\x00-\x1f\x7f]/.test(value)
    )
      fail(code);
    return value.trim();
  }
  function requestReference(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(value))
      fail("INVALID_REQUEST_ID");
    return value;
  }
  // Convert exact decimal values to canonical INR strings without floating point math.
  function money(value, { allowZero = false, allowNumber = false } = {}) {
    if (allowNumber && typeof value === "number" && Number.isFinite(value))
      value = String(value);
    if (
      typeof value !== "string" ||
      !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value)
    )
      fail("INVALID_AMOUNT");
    const [whole, fraction = ""] = value.split(".");
    const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
    if (!allowZero && paise === 0n) fail("INVALID_AMOUNT");
    return `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
  }
  function httpsUrl(value, code) {
    let url;
    try {
      url = new URL(value);
    } catch {
      fail(code);
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash
    )
      fail(code);
    return url;
  }
  // A browser return to the local frontend is allowed only in explicit development.
  // Checkout URLs still use httpsUrl and never receive this exception.
  function redirectUrl(value, env) {
    let url;
    try {
      url = new URL(value);
    } catch {
      fail("RETURN_URL_REQUIRED");
    }
    if (
      env.APP_ENV === "development" &&
      (env.NODE_ENV === undefined || env.NODE_ENV === "development") &&
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.hash
    )
      return url;
    return httpsUrl(value, "RETURN_URL_REQUIRED");
  }
  function optionalText(value, max = 255) {
    return value == null || value === ""
      ? null
      : text(value, max, "INVALID_RESPONSE");
  }
  function optionalMoney(value) {
    return value == null || value === ""
      ? null
      : money(value, { allowZero: true });
  }
  return {
    fail,
    record,
    text,
    requestReference,
    money,
    httpsUrl,
    redirectUrl,
    optionalText,
    optionalMoney,
  };
}

// Classify provider errors without logging raw messages, tokens, URLs or identity data.
function providerDetails(httpStatus, body) {
  const allowed = new Set([
    "TXN",
    "TXF",
    "ERR",
    "ERROR",
    "SUCCESS",
    "FAILED",
    "PENDING",
  ]);
  const providerStatus =
    [body?.statuscode, body?.status].find((value) => allowed.has(value)) ??
    "UNKNOWN";
  const message = typeof body?.message === "string" ? body.message : "";
  const patterns = [
    [/request.?id|reference/i, "REFERENCE_REJECTED"],
    [/redirect|return.?url/i, "RETURN_URL_REJECTED"],
    [/whitelist|ip address|ip not/i, "IP_RESTRICTION"],
    [/token|unauthori[sz]ed|credential/i, "AUTH_REJECTED"],
    [/mobile|phone/i, "MOBILE_REJECTED"],
    [/email/i, "EMAIL_REJECTED"],
    [/amount|limit/i, "AMOUNT_REJECTED"],
    [/service|gateway/i, "SERVICE_REJECTED"],
  ];
  const reason =
    patterns.find(([pattern]) => pattern.test(message))?.[1] ??
    (/certificate.*expired/i.test(message)
      ? "CERT_HAS_EXPIRED"
      : "UNCLASSIFIED_PROVIDER_RESPONSE");
  const minimum = message.match(
    /\b(?:amount(?: field)? must be at least|minimum(?: transaction)? amount(?: is|:)?)[ \t]+(?:INR\s*|₹\s*)?(\d{1,10}(?:\.\d{1,2})?)\b/i,
  )?.[1];
  return {
    httpStatus,
    providerStatus,
    reason,
    ...(reason === "AMOUNT_REJECTED" && minimum
      ? { minimumAmount: minimum }
      : {}),
  };
}

// Allow only fixed machine codes and bounded numeric HTTP status in logs.
// Never copy raw provider bodies, error messages, credentials or customer data.
const DIAGNOSTIC_REASONS = new Set([
  "REFERENCE_REJECTED",
  "RETURN_URL_REJECTED",
  "IP_RESTRICTION",
  "AUTH_REJECTED",
  "MOBILE_REJECTED",
  "EMAIL_REJECTED",
  "AMOUNT_REJECTED",
  "SERVICE_REJECTED",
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
const DIAGNOSTIC_STATUSES = new Set([
  "TXN",
  "TXF",
  "ERR",
  "ERROR",
  "SUCCESS",
  "FAILED",
  "PENDING",
  "UNKNOWN",
]);
export function safeProviderDiagnostic(details) {
  return {
    ...(DIAGNOSTIC_REASONS.has(details?.reason)
      ? { reason: details.reason }
      : {}),
    ...(Number.isInteger(details?.httpStatus) &&
    details.httpStatus >= 100 &&
    details.httpStatus <= 599
      ? { httpStatus: details.httpStatus }
      : {}),
    ...(DIAGNOSTIC_STATUSES.has(details?.providerStatus)
      ? { providerStatus: details.providerStatus }
      : {}),
  };
}

function createNixaPayinProvider(
  profile,
  { env = process.env, fetchImpl = globalThis.fetch } = {},
) {
  const makeError = makeProviderError(profile);
  const {
    fail,
    record,
    text,
    requestReference,
    money,
    httpsUrl,
    redirectUrl,
    optionalText,
    optionalMoney,
  } = createValidation(makeError);
  const expectedStatusService = () =>
    text(
      profile.statusService ?? env[profile.statusServiceKey],
      255,
      "STATUS_SERVICE_UNCONFIRMED",
    );
  // A gateway may supply its own return URL. Only explicit development permits
  // HTTP loopback; production requires HTTPS.
  // Existing-order verification does not depend on return URL readiness.
  function configuredReturnUrl() {
    const override = profile.returnUrlKey
      ? env[profile.returnUrlKey]?.trim()
      : undefined;
    const value = override || env.NIXASOFT_ADD_MONEY_REDIRECT_URL;
    return redirectUrl(value, env);
  }
  function config(initiation = false) {
    const token = env[profile.tokenKey]?.trim();
    const timeout = Number(env.NIXASOFT_TIMEOUT_MS || 15000);
    if (
      !token ||
      /placeholder|replace|example/i.test(token) ||
      /[\r\n]/.test(token) ||
      !Number.isInteger(timeout) ||
      timeout < 1000 ||
      timeout > 60000 ||
      typeof fetchImpl !== "function"
    ) {
      fail("CONFIGURATION_REQUIRED");
    }
    let authorization;
    if (initiation && profile.basicAuthKey) {
      authorization = env[profile.basicAuthKey]?.trim();
      if (!authorization || !/^Basic [A-Za-z0-9+/]+={0,2}$/.test(authorization))
        fail("BASIC_AUTH_REQUIRED");
    }
    return { token, timeout, authorization };
  }
  async function post(path, payload, { token, timeout, authorization }) {
    let response;
    try {
      response = await fetchImpl(`${BASE}/${path}`, {
        method: "POST",
        headers: {
          apiToken: token,
          ...(authorization ? { Authorization: authorization } : {}),
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout),
        redirect: "error",
      });
    } catch (error) {
      // Never retry a possibly accepted initiation. Preserve only safe diagnostic fields.
      const cause = error?.cause?.code;
      const networkCodes = new Set([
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
      throw makeError("PROVIDER_OUTCOME_UNKNOWN", {
        reason:
          error?.name === "TimeoutError"
            ? "TIMEOUT"
            : networkCodes.has(cause)
              ? cause
              : "NETWORK_OR_REDIRECT",
      });
    }
    let body;
    try {
      body = await response.json();
    } catch {
      throw makeError(
        response.ok ? "INVALID_RESPONSE" : "PROVIDER_OUTCOME_UNKNOWN",
        { httpStatus: response.status, reason: "NON_JSON_RESPONSE" },
      );
    }
    // The observed 404 is evidence of an absent lookup, not a terminal payment failure.
    if (
      path === "check-status" &&
      response.status === 404 &&
      body?.status === "ERR" &&
      body?.message === "Transaction not found"
    ) {
      throw makeError("ORDER_NOT_FOUND", { httpStatus: 404 });
    }
    if (!response.ok)
      throw makeError(
        "PROVIDER_OUTCOME_UNKNOWN",
        providerDetails(response.status, body),
      );
    return record(body, "INVALID_RESPONSE");
  }

  function checkoutHosts() {
    const hosts = new Set(
      (env[profile.hostsKey] || "")
        .split(",")
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean),
    );
    if (!hosts.size) fail("CHECKOUT_HOST_REQUIRED");
    return hosts;
  }
  function checkoutSettings() {
    if (env[profile.enabledKey] !== "true") fail("DISABLED");
    const settings = config(true);
    const returnUrl = configuredReturnUrl();
    checkoutHosts();
    expectedStatusService();
    return { settings, returnUrl };
  }
  function assertReady() {
    checkoutSettings();
  }

  function validateCheckoutUrl(value) {
    const hosts = checkoutHosts();
    const checkout = httpsUrl(
      text(value, 4096, "INVALID_RESPONSE"),
      "INVALID_CHECKOUT_URL",
    );
    if (!hosts.has(checkout.hostname.toLowerCase()))
      fail("CHECKOUT_HOST_REJECTED");
    return checkout.toString();
  }
  async function initiate({ customer, amount, requestId } = {}) {
    const { settings, returnUrl } = checkoutSettings();
    record(customer, "INVALID_CUSTOMER");
    const beneficiaryName = text(customer.name, 100, "INVALID_CUSTOMER");
    const storedMobile = text(customer.mobile, 32, "INVALID_CUSTOMER");
    const mobileNumber = storedMobile.replace(
      /^(?:\+91|91)(?=[6-9]\d{9}$)/,
      "",
    );
    if (!/^[6-9]\d{9}$/.test(mobileNumber)) fail("INVALID_CUSTOMER");
    const emailId = text(customer.email, 254, "INVALID_CUSTOMER");
    if (
      !/^\+?\d{8,15}$/.test(mobileNumber) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailId)
    )
      fail("INVALID_CUSTOMER");
    const payable = money(amount);
    const reference = requestReference(requestId);
    // The provider adapter owns the browser-return contract; it is never payment evidence.
    profile.prepareReturnUrl(returnUrl, reference);
    const fields = profile.customerFields ?? {
      name: "beneficiaryName",
      phone: "mobileNumber",
      email: "emailId",
    };
    const body = await post(
      `payin/${profile.endpoint}`,
      {
        [fields.name]: beneficiaryName,
        [fields.phone]: mobileNumber,
        [fields.email]: emailId,
        amount: payable,
        [profile.redirectField]: returnUrl.toString(),
        ...(profile.returnStatusUrls ? { surl: returnUrl.toString(), furl: returnUrl.toString() } : {}),
        requestId: reference,
      },
      settings,
    );
    // Initiation never confirms funds; terminal initiation codes depend on the adapter.
    if (
      body.statuscode !== "TXN" &&
      !(profile.supportsTxf && body.statuscode === "TXF")
    )
      throw makeError(
        "PROVIDER_OUTCOME_UNKNOWN",
        providerDetails(undefined, body),
      );
    // Some documented initiation contracts do not echo the amount. This is not payment evidence;
    // the immutable requested amount must still match the independent Check Status response.
    if (
      !profile.allowMissingInitiationAmount ||
      Object.hasOwn(body, "amount")
    ) {
      if (money(body.amount) !== payable) fail("AMOUNT_MISMATCH");
    }
    const orderId = text(body.order_id, 255, "INVALID_RESPONSE");
    // Extra echoed fields are not required, but never ignore a contradictory request ID.
    if (body.requestId !== undefined && body.requestId !== reference)
      fail("REFERENCE_MISMATCH");
    const checkout = body[profile.checkoutField];
    const alternate = profile.alternateCheckoutField ? body[profile.alternateCheckoutField] : undefined;
    if (checkout !== undefined && alternate !== undefined && checkout !== alternate)
      fail("INVALID_RESPONSE");
    const checkoutValue = checkout ?? alternate;
    if (body.statuscode === "TXF") {
      if (checkoutValue !== "") fail("INVALID_RESPONSE");
      // PayTeam classified TXF reason
      const reason = safeProviderDiagnostic(
        providerDetails(undefined, body),
      ).reason;
      return {
        requestId: reference,
        orderId,
        amount: payable,
        status: "FAILED",
        paymentUrl: null,
        ...(reason && reason !== "UNCLASSIFIED_PROVIDER_RESPONSE"
          ? { diagnosticReason: reason }
          : {}),
      };
    }
    return {
      requestId: reference,
      orderId,
      amount: payable,
      status: "PENDING",
      paymentUrl: validateCheckoutUrl(checkoutValue),
      ...(profile.gatewayOrderReference && body.gateway_order_id !== undefined
        ? { gatewayOrderId: text(body.gateway_order_id, 255, "INVALID_RESPONSE") }
        : {}),
    };
  }

  // Worker readiness only: existing orders need no enabled flag, return URL,
  // checkout hosts or initiation-only Basic authorization.
  function statusConfigured() {
    try {
      config();
      expectedStatusService();
      return true;
    } catch {
      return false;
    }
  }

  // Check existing orders even when new initiations are disabled. The caller must
  // supply the immutable stored order, NOT IDs or amounts supplied by the browser.
  async function checkStatus({ requestId, orderId, amount } = {}) {
    const settings = config();
    const expectedService = expectedStatusService();
    const reference = requestReference(requestId);
    const expectedOrder =
      orderId == null ? null : text(orderId, 255, "INVALID_ORDER_ID");
    const payable = money(amount);
    const body = await post("check-status", { requestId: reference }, settings);
    // Some providers return an application-level rejection with HTTP 200.
    // It is not a mismatched order or a terminal failed payment.
    if (
      ["ERR", "ERROR"].includes(body.statuscode) ||
      ["ERR", "ERROR"].includes(body.status)
    ) {
      throw makeError("STATUS_LOOKUP_REJECTED", providerDetails(200, body));
    }
    if (
      body.requestId !== reference ||
      (expectedOrder !== null && body.orderId !== expectedOrder)
    )
      fail("REFERENCE_MISMATCH");
    const verifiedOrder = text(body.orderId, 255, "INVALID_RESPONSE");
    if (body.service !== expectedService) fail("STATUS_SERVICE_MISMATCH");
    if (money(body.amount) !== payable) fail("AMOUNT_MISMATCH");
    // Exact enum is a provisional policy pending provider confirmation.
    // Any unknown spelling/code must remain unresolved, never imply success.
    if (!STATUSES.has(body.status)) fail("STATUS_UNCONFIRMED");
    const methodDetails =
      profile.prefix === "PG1" && body.payment_mode != null
        ? {
            paymentMode: optionalText(body.payment_mode, 64),
            network: optionalText(body.network, 64),
            subtype: optionalText(body.subtype, 64),
          }
        : null;
    const result = {
      requestId: reference,
      orderId: verifiedOrder,
      amount: payable,
      status: body.status,
      charges: optionalMoney(body.charges),
      settlementAmount: optionalMoney(body.settlement_amount),
      utr: optionalText(body.utr),
      paymentMode: optionalText(body.mode, 64),
      ...(methodDetails ? { methodDetails } : {}),
    };
    // Only the server-to-server response can carry this signal. Never copy it
    // from callbacks, request JSON, or the checkout initiation response.
    if (result.status === "SUCCESS" && result.utr && result.settlementAmount) {
      const fields = Object.keys(body).filter(key => /^(settlement|clearing)_?status$/i.test(key));
      if (fields.length === 1 && ["CLEARED", "SETTLED"].includes(body[fields[0]]))
        clearing.set(result, { prefix: profile.prefix, field: fields[0], value: body[fields[0]] });
    }
    return result;
  }
  return Object.freeze({
    assertReady,
    statusConfigured,
    validateCheckoutUrl,
    initiate,
    checkStatus,
  });
}

export {
  createNixaPayinProvider,
  createValidation,
  makeProviderError,
  STATUSES,
};

const clearing = new WeakMap();
export function checkStatusClearing(result) {
  return clearing.get(result);
}
