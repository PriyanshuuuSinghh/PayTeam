// Silver PG 5 only. Provider transport, response validation and callback hints.
// No database writes, automatic retries, or wallet settlement in this module.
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
const fail = (code) => { throw new SilverPg5Error(code); };
function record(value, code) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
  return value;
}
function text(value, max, code) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) fail(code);
  return value.trim();
}
function requestReference(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(value)) fail("PG5_INVALID_REQUEST_ID");
  return value;
}
// Convert exact decimal values to canonical INR strings without floating point math.
function money(value, { allowZero = false, allowNumber = false } = {}) {
  if (allowNumber && typeof value === "number" && Number.isFinite(value)) value = String(value);
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value)) fail("PG5_INVALID_AMOUNT");
  const [whole, fraction = ""] = value.split(".");
  const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (!allowZero && paise === 0n) fail("PG5_INVALID_AMOUNT");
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
  try { url = new URL(value); } catch { fail("PG5_RETURN_URL_REQUIRED"); }
  if (env.APP_ENV === "development" &&
      (env.NODE_ENV === undefined || env.NODE_ENV === "development") &&
      url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) &&
      !url.username && !url.password && !url.hash) return url;
  return httpsUrl(value, "PG5_RETURN_URL_REQUIRED");
}
function optionalText(value, max = 255) {
  return value == null || value === "" ? null : text(value, max, "PG5_INVALID_RESPONSE");
}
function optionalMoney(value) {
  return value == null || value === "" ? null : money(value, { allowZero: true });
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

function createSilverPg5Provider({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  function config() {
    const token = env.NIXASOFT_SILVER_PG_5_API_TOKEN?.trim();
    const timeout = Number(env.NIXASOFT_TIMEOUT_MS || 15000);
    if (!token || /placeholder|replace|example/i.test(token) || /[\r\n]/.test(token) ||
        !Number.isInteger(timeout) || timeout < 1000 || timeout > 60000 || typeof fetchImpl !== "function") {
      fail("PG5_CONFIGURATION_REQUIRED");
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
      throw new SilverPg5Error("PG5_PROVIDER_OUTCOME_UNKNOWN", {
        reason: error?.name === "TimeoutError" ? "TIMEOUT" : networkCodes.has(cause) ? cause : "NETWORK_OR_REDIRECT",
      });
    }
    let body;
    try { body = await response.json(); } catch {
      throw new SilverPg5Error(response.ok ? "PG5_INVALID_RESPONSE" : "PG5_PROVIDER_OUTCOME_UNKNOWN", { httpStatus: response.status, reason: "NON_JSON_RESPONSE" });
    }
    // The observed 404 is evidence of an absent lookup, not a terminal payment failure.
    if (path === "check-status" && response.status === 404 && body?.status === "ERR" && body?.message === "Transaction not found") {
      throw new SilverPg5Error("PG5_ORDER_NOT_FOUND", { httpStatus: 404 });
    }
    if (!response.ok) throw new SilverPg5Error("PG5_PROVIDER_OUTCOME_UNKNOWN", providerDetails(response.status, body));
    return record(body, "PG5_INVALID_RESPONSE");
  }

  // Refuse new orders until both initiation and status verification can be configured.
  function assertReady() {
    if (env.NIXASOFT_SILVER_PG_5_ENABLED !== "true") fail("PG5_DISABLED");
    config();
    redirectUrl(env.NIXASOFT_ADD_MONEY_REDIRECT_URL, env);
    if (!(env.NIXASOFT_CHECKOUT_ALLOWED_HOSTS || "").split(",").some((host) => host.trim())) fail("PG5_CHECKOUT_HOST_REQUIRED");
    text(env.NIXASOFT_SILVER_PG_5_STATUS_SERVICE, 255, "PG5_STATUS_SERVICE_UNCONFIRMED");
  }

  async function initiate({ customer, amount, requestId } = {}) {
    if (env.NIXASOFT_SILVER_PG_5_ENABLED !== "true") fail("PG5_DISABLED");
    const settings = config();
    const returnUrl = redirectUrl(env.NIXASOFT_ADD_MONEY_REDIRECT_URL, env);
    const hosts = new Set((env.NIXASOFT_CHECKOUT_ALLOWED_HOSTS || "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
    if (!hosts.size) fail("PG5_CHECKOUT_HOST_REQUIRED");
    record(customer, "PG5_INVALID_CUSTOMER");
    const beneficiaryName = text(customer.name, 100, "PG5_INVALID_CUSTOMER");
    const storedMobile = text(customer.mobile, 32, "PG5_INVALID_CUSTOMER");
    const mobileNumber = storedMobile.replace(/^(?:\+91|91)(?=[6-9]\d{9}$)/, "");
    if (!/^[6-9]\d{9}$/.test(mobileNumber)) fail("PG5_INVALID_CUSTOMER");
    const emailId = text(customer.email, 254, "PG5_INVALID_CUSTOMER");
    if (!/^\+?\d{8,15}$/.test(mobileNumber) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailId)) fail("PG5_INVALID_CUSTOMER");
    const payable = money(amount);
    const reference = requestReference(requestId);
    // Reference is only a lookup key; the browser return is never payment evidence.
    returnUrl.searchParams.set("requestId", reference);
    const body = await post("payin/nixa-silver-5", {
      beneficiaryName, mobileNumber, emailId, amount: payable, redirectUrl: returnUrl.toString(), requestId: reference,
    }, settings);
    // Silver PG 5 docs only require statuscode, order_id, amount and payment_link.
    if (body.statuscode !== "TXN" && body.statuscode !== "TXF") throw new SilverPg5Error("PG5_PROVIDER_OUTCOME_UNKNOWN", providerDetails(undefined, body));
    if (money(body.amount) !== payable) fail("PG5_AMOUNT_MISMATCH");
    const orderId = text(body.order_id, 255, "PG5_INVALID_RESPONSE");
    // Extra echoed fields are not required, but never ignore a contradictory request ID.
    if (body.requestId !== undefined && body.requestId !== reference) fail("PG5_REFERENCE_MISMATCH");
    if (body.statuscode === "TXF") {
      if (body.payment_link !== "") fail("PG5_INVALID_RESPONSE");
      return { requestId: reference, orderId, amount: payable, status: "FAILED", paymentUrl: null };
    }
    const checkout = httpsUrl(text(body.payment_link, 4096, "PG5_INVALID_RESPONSE"), "PG5_INVALID_CHECKOUT_URL");
    if (!hosts.has(checkout.hostname.toLowerCase())) fail("PG5_CHECKOUT_HOST_REJECTED");
    return { requestId: reference, orderId, amount: payable, status: "PENDING", paymentUrl: checkout.toString() };
  }

  // Check existing orders even when new initiations are disabled. The caller must
  // supply the immutable stored order, NOT IDs or amounts supplied by the browser.
  async function checkStatus({ requestId, orderId, amount } = {}) {
    const settings = config();
    const expectedService = text(env.NIXASOFT_SILVER_PG_5_STATUS_SERVICE, 255, "PG5_STATUS_SERVICE_UNCONFIRMED");
    const reference = requestReference(requestId);
    const expectedOrder = orderId == null ? null : text(orderId, 255, "PG5_INVALID_ORDER_ID");
    const payable = money(amount);
    const body = await post("check-status", { requestId: reference }, settings);
    if (body.requestId !== reference || (expectedOrder !== null && body.orderId !== expectedOrder)) fail("PG5_REFERENCE_MISMATCH");
    const verifiedOrder = text(body.orderId, 255, "PG5_INVALID_RESPONSE");
    if (body.service !== expectedService) fail("PG5_STATUS_SERVICE_MISMATCH");
    if (money(body.amount) !== payable) fail("PG5_AMOUNT_MISMATCH");
    // Exact enum is a provisional policy pending provider confirmation.
    // Any unknown spelling/code must remain unresolved, never imply success.
    if (!STATUSES.has(body.status)) fail("PG5_STATUS_UNCONFIRMED");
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
  const body = record(input, "PG5_INVALID_CALLBACK");
  if (!STATUSES.has(body.status)) fail("PG5_INVALID_CALLBACK_STATUS");
  return {
    requestId: requestReference(body.requestId),
    orderId: text(body.orderId, 255, "PG5_INVALID_CALLBACK"),
    amount: money(body.amount, { allowNumber: true }),
    reportedStatus: body.status,
  };
}

export { createSilverPg5Provider, parseSilverPg5CallbackHint, SilverPg5Error };
