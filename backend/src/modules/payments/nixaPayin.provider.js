// Shared NIXA pay-in transport and strict response validation.
// No database writes, automatic retries, callback routes, or wallet settlement.
const BASE = "https://api.nixasoft.in/api/service";
const STATUSES = new Set(["SUCCESS", "FAILED", "PENDING"]);

class SilverPg5Error extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "SilverPg5Error";
    this.code = code;
    this.details = details;
  }
}
class NixaPayinError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "NixaPayinError";
    this.code = code;
    this.details = details;
  }
}

// Only server-owned, verified initiation contracts are selectable. Do not use
// a browser-provided endpoint, token, checkout host, or response field name.
const PROFILES = Object.freeze({
  SILVER_PG_5: Object.freeze({
    endpoint: "nixa-silver-5", prefix: "PG5", ErrorType: SilverPg5Error,
    enabledKey: "NIXASOFT_SILVER_PG_5_ENABLED", tokenKey: "NIXASOFT_SILVER_PG_5_API_TOKEN",
    hostsKey: "NIXASOFT_CHECKOUT_ALLOWED_HOSTS", statusServiceKey: "NIXASOFT_SILVER_PG_5_STATUS_SERVICE",
    redirectField: "redirectUrl", checkoutField: "payment_link", supportsTxf: true,
  }),
  SILVER_PG_3: Object.freeze({
    endpoint: "nixa-silver-3", prefix: "PG3", ErrorType: NixaPayinError,
    enabledKey: "NIXASOFT_SILVER_PG_3_ENABLED", tokenKey: "NIXASOFT_SILVER_PG_3_API_TOKEN",
    hostsKey: "NIXASOFT_SILVER_PG_3_CHECKOUT_ALLOWED_HOSTS", statusService: "Silver-3",
    redirectField: "redirect_url", checkoutField: "payment_link", supportsTxf: false,
    returnUrlKey: "NIXASOFT_SILVER_PG_3_REDIRECT_URL",
  }),
});
const makeProviderError = (profile) => (code, details) => new profile.ErrorType(`${profile.prefix}_${code}`, details);

function createValidation(makeError) {
  const fail = (code) => { throw makeError(code); };
  function record(value, code) {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
    return value;
  }
  function text(value, max, code) {
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) fail(code);
    return value.trim();
  }
  function requestReference(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(value)) fail("INVALID_REQUEST_ID");
    return value;
  }
  // Convert exact decimal values to canonical INR strings without floating point math.
  function money(value, { allowZero = false, allowNumber = false } = {}) {
    if (allowNumber && typeof value === "number" && Number.isFinite(value)) value = String(value);
    if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value)) fail("INVALID_AMOUNT");
    const [whole, fraction = ""] = value.split(".");
    const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
    if (!allowZero && paise === 0n) fail("INVALID_AMOUNT");
    return `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;
  }
  function httpsUrl(value, code) {
    let url;
    try { url = new URL(value); } catch { fail(code); }
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) fail(code);
    return url;
  }
  // A browser return to the local frontend is allowed only in explicit development.
  // Checkout URLs still use httpsUrl and never receive this exception.
  function redirectUrl(value, env) {
    let url;
    try { url = new URL(value); } catch { fail("RETURN_URL_REQUIRED"); }
    if (env.APP_ENV === "development" &&
        (env.NODE_ENV === undefined || env.NODE_ENV === "development") &&
        url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) &&
        !url.username && !url.password && !url.hash) return url;
    return httpsUrl(value, "RETURN_URL_REQUIRED");
  }
  function optionalText(value, max = 255) {
    return value == null || value === "" ? null : text(value, max, "INVALID_RESPONSE");
  }
  function optionalMoney(value) {
    return value == null || value === "" ? null : money(value, { allowZero: true });
  }
  return { fail, record, text, requestReference, money, httpsUrl, redirectUrl, optionalText, optionalMoney };
}

// Classify provider errors without logging raw messages, tokens, URLs or identity data.
function providerDetails(httpStatus, body) {
  const allowed = new Set(["TXN", "TXF", "ERR", "ERROR", "SUCCESS", "FAILED", "PENDING"]);
  const providerStatus = [body?.statuscode, body?.status].find(value => allowed.has(value)) ?? "UNKNOWN";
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
  const reason = patterns.find(([pattern]) => pattern.test(message))?.[1] ?? "UNCLASSIFIED_PROVIDER_RESPONSE";
  return { httpStatus, providerStatus, reason };
}

function createNixaPayinProvider(gatewayCode, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const profile = Object.hasOwn(PROFILES, gatewayCode) ? PROFILES[gatewayCode] : null;
  if (!profile) throw new NixaPayinError("NIXA_GATEWAY_UNSUPPORTED");
  const makeError = makeProviderError(profile);
  const { fail, record, text, requestReference, money, httpsUrl, redirectUrl, optionalText, optionalMoney } = createValidation(makeError);
  const expectedStatusService = () => text(profile.statusService ?? env[profile.statusServiceKey], 255, "STATUS_SERVICE_UNCONFIRMED");
  // PG3 can use a separate return URL. The same strict development-only
  // loopback exception used by PG5 applies; production still requires HTTPS.
  // Existing-order verification does not depend on return URL readiness.
  function configuredReturnUrl() {
    const override = profile.returnUrlKey ? env[profile.returnUrlKey]?.trim() : undefined;
    const value = override || env.NIXASOFT_ADD_MONEY_REDIRECT_URL;
    return redirectUrl(value, env);
  }
  function config() {
    const token = env[profile.tokenKey]?.trim();
    const timeout = Number(env.NIXASOFT_TIMEOUT_MS || 15000);
    if (!token || /placeholder|replace|example/i.test(token) || /[\r\n]/.test(token) ||
        !Number.isInteger(timeout) || timeout < 1000 || timeout > 60000 || typeof fetchImpl !== "function") {
      fail("CONFIGURATION_REQUIRED");
    }
    return { token, timeout };
  }
  async function post(path, payload, { token, timeout }) {
    let response;
    try {
      response = await fetchImpl(`${BASE}/${path}`, {
        method: "POST",
        headers: { apiToken: token, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout),
        redirect: "error",
      });
    } catch (error) {
      // Never retry a possibly accepted initiation. Preserve only safe diagnostic fields.
      const cause = error?.cause?.code;
      const networkCodes = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN"]);
      throw makeError("PROVIDER_OUTCOME_UNKNOWN", {
        reason: error?.name === "TimeoutError" ? "TIMEOUT" : networkCodes.has(cause) ? cause : "NETWORK_OR_REDIRECT",
      });
    }
    let body;
    try { body = await response.json(); } catch {
      throw makeError(response.ok ? "INVALID_RESPONSE" : "PROVIDER_OUTCOME_UNKNOWN", { httpStatus: response.status, reason: "NON_JSON_RESPONSE" });
    }
    // The observed 404 is evidence of an absent lookup, not a terminal payment failure.
    if (path === "check-status" && response.status === 404 && body?.status === "ERR" && body?.message === "Transaction not found") {
      throw makeError("ORDER_NOT_FOUND", { httpStatus: 404 });
    }
    if (!response.ok) throw makeError("PROVIDER_OUTCOME_UNKNOWN", providerDetails(response.status, body));
    return record(body, "INVALID_RESPONSE");
  }

  // Refuse new orders until both initiation and status verification can be configured.
  function assertReady() {
    if (env[profile.enabledKey] !== "true") fail("DISABLED");
    config();
    configuredReturnUrl();
    if (!(env[profile.hostsKey] || "").split(",").some((host) => host.trim())) fail("CHECKOUT_HOST_REQUIRED");
    expectedStatusService();
  }

  async function initiate({ customer, amount, requestId } = {}) {
    if (env[profile.enabledKey] !== "true") fail("DISABLED");
    const settings = config();
    const returnUrl = configuredReturnUrl();
    const hosts = new Set((env[profile.hostsKey] || "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
    if (!hosts.size) fail("CHECKOUT_HOST_REQUIRED");
    record(customer, "INVALID_CUSTOMER");
    const beneficiaryName = text(customer.name, 100, "INVALID_CUSTOMER");
    const storedMobile = text(customer.mobile, 32, "INVALID_CUSTOMER");
    const mobileNumber = storedMobile.replace(/^(?:\+91|91)(?=[6-9]\d{9}$)/, "");
    if (!/^[6-9]\d{9}$/.test(mobileNumber)) fail("INVALID_CUSTOMER");
    const emailId = text(customer.email, 254, "INVALID_CUSTOMER");
    if (!/^\+?\d{8,15}$/.test(mobileNumber) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailId)) fail("INVALID_CUSTOMER");
    const payable = money(amount);
    const reference = requestReference(requestId);
    // PG3's plain localhost URL is the contract verified in Postman. Keep the
    // reference in the request body, and recover the invoice from the checkout tab.
    // Other returns retain their explicit lookup key, never payment evidence.
    if (profile.prefix === "PG3" && returnUrl.protocol === "http:") {
      returnUrl.search = "";
    } else {
      returnUrl.searchParams.set("requestId", reference);
    }
    const body = await post(`payin/${profile.endpoint}`, {
      beneficiaryName, mobileNumber, emailId, amount: payable, [profile.redirectField]: returnUrl.toString(), requestId: reference,
    }, settings);
    // Initiation never confirms funds. PG3 TXF semantics are not yet verified.
    if (body.statuscode !== "TXN" && !(profile.supportsTxf && body.statuscode === "TXF")) throw makeError("PROVIDER_OUTCOME_UNKNOWN", providerDetails(undefined, body));
    if (money(body.amount) !== payable) fail("AMOUNT_MISMATCH");
    const orderId = text(body.order_id, 255, "INVALID_RESPONSE");
    // Extra echoed fields are not required, but never ignore a contradictory request ID.
    if (body.requestId !== undefined && body.requestId !== reference) fail("REFERENCE_MISMATCH");
    if (body.statuscode === "TXF") {
      if (body[profile.checkoutField] !== "") fail("INVALID_RESPONSE");
      return { requestId: reference, orderId, amount: payable, status: "FAILED", paymentUrl: null };
    }
    const checkout = httpsUrl(text(body[profile.checkoutField], 4096, "INVALID_RESPONSE"), "INVALID_CHECKOUT_URL");
    if (!hosts.has(checkout.hostname.toLowerCase())) fail("CHECKOUT_HOST_REJECTED");
    return { requestId: reference, orderId, amount: payable, status: "PENDING", paymentUrl: checkout.toString() };
  }

  // Check existing orders even when new initiations are disabled. The caller must
  // supply the immutable stored order, NOT IDs or amounts supplied by the browser.
  async function checkStatus({ requestId, orderId, amount } = {}) {
    const settings = config();
    const expectedService = expectedStatusService();
    const reference = requestReference(requestId);
    const expectedOrder = orderId == null ? null : text(orderId, 255, "INVALID_ORDER_ID");
    const payable = money(amount);
    const body = await post("check-status", { requestId: reference }, settings);
    if (body.requestId !== reference || (expectedOrder !== null && body.orderId !== expectedOrder)) fail("REFERENCE_MISMATCH");
    const verifiedOrder = text(body.orderId, 255, "INVALID_RESPONSE");
    if (body.service !== expectedService) fail("STATUS_SERVICE_MISMATCH");
    if (money(body.amount) !== payable) fail("AMOUNT_MISMATCH");
    // Exact enum is a provisional policy pending provider confirmation.
    // Any unknown spelling/code must remain unresolved, never imply success.
    if (!STATUSES.has(body.status)) fail("STATUS_UNCONFIRMED");
    return {
      requestId: reference, orderId: verifiedOrder, amount: payable, status: body.status,
      charges: optionalMoney(body.charges), settlementAmount: optionalMoney(body.settlement_amount),
      utr: optionalText(body.utr), paymentMode: optionalText(body.mode, 64),
    };
  }
  return Object.freeze({ assertReady, initiate, checkStatus });
}

// A callback is an untrusted notification, not proof of payment. Do not register
// a public handler until provider transport/authentication/acknowledgement is known.
// A future handler must rate-limit, match a stored order and call checkStatus.
function parseSilverPg5CallbackHint(input) {
  const { fail, record, requestReference, text, money } = createValidation(makeProviderError(PROFILES.SILVER_PG_5));
  const body = record(input, "INVALID_CALLBACK");
  if (!STATUSES.has(body.status)) fail("INVALID_CALLBACK_STATUS");
  return {
    requestId: requestReference(body.requestId),
    orderId: text(body.orderId, 255, "INVALID_CALLBACK"),
    amount: money(body.amount, { allowNumber: true }),
    reportedStatus: body.status,
  };
}

// Keep the existing PG5 import contract; additional adapters use the same factory.
const createSilverPg5Provider = (options) => createNixaPayinProvider("SILVER_PG_5", options);
const createSilverPg3Provider = (options) => createNixaPayinProvider("SILVER_PG_3", options);

export { createSilverPg5Provider, createSilverPg3Provider, parseSilverPg5CallbackHint, SilverPg5Error, NixaPayinError };
