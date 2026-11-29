const BASE_URL = "https://api.nixasoft.in/api/service/payin/";

const PROVIDERS = Object.freeze({
  SILVER_PG_1: { suffix: "nixa-silver-1", class: "SILVER", nameFields: ["beneficiaryName", "mobileNumber", "emailId"], redirectField: "redirectUrl" },
  SILVER_PG_2: { suffix: "nixa-silver-2", class: "SILVER", nameFields: ["beneficiaryName", "mobileNumber", "emailId"], redirectField: "redirect_url" },
  SILVER_PG_3: { suffix: "nixa-silver-3", class: "SILVER", nameFields: ["beneficiaryName", "mobileNumber", "emailId"], redirectField: "redirectUrl" },
  SILVER_PG_4: { suffix: "nixa-silver-4", class: "SILVER", nameFields: ["beneficiaryName", "mobileNumber", "emailId"], redirectField: "redirectUrl" },
  SILVER_PG_5: { suffix: "nixa-silver-5", class: "SILVER", nameFields: ["beneficiaryName", "mobileNumber", "emailId"], redirectField: "redirectUrl" },
  PREMIUM_PG_1: { suffix: "premium-pg-1", class: "PREMIUM", nameFields: ["customer_name", "customer_phone", "customer_email"], redirectField: "redirect_url" },
  PREMIUM_PG_2: { suffix: "premium-pg-2", class: "PREMIUM", nameFields: ["beneficiaryName", "mobileNumber", "emailId"], redirectField: "redirect_url" },
  PREMIUM_PG_3: { suffix: "premium-pg-3", class: "PREMIUM", nameFields: ["customer_name", "customer_phone", "customer_email"], redirectField: "redirect_url" },
  PREMIUM_PG_4: { suffix: "premium-pg-4", class: "PREMIUM", nameFields: ["customer_name", "customer_phone", "customer_email"], redirectField: "redirect_url" },
});

function tokenVariable(pg) {
  return pg === "PREMIUM_PG_3" ? "NIXASOFT_PREMIUM_PG3_API_TOKEN" : `NIXASOFT_${pg}_API_TOKEN`;
}

function enabledVariable(pg) {
  return pg === "PREMIUM_PG_3" ? "NIXASOFT_PREMIUM_PG3_ENABLED" : `NIXASOFT_${pg}_ENABLED`;
}

class NixasoftPgError extends Error {
  constructor(code, initiationStatusCode = null) {
    super(code);
    this.name = "NixasoftPgError";
    this.code = code;
    this.initiationStatusCode = initiationStatusCode;
    if (code === "PROVIDER_CONFIGURATION_ERROR") this.statusCode = 503;
  }
}

function createNixasoftPgProvider({ pg, fetchImpl = globalThis.fetch, env = process.env, timeoutMs = Number(env.NIXASOFT_TIMEOUT_MS || 15000) } = {}) {
  const definition = PROVIDERS[pg];
  if (!definition) throw new NixasoftPgError("PROVIDER_CONFIGURATION_ERROR");

  function assertReady() {
    if (!definition.suffix) throw new NixasoftPgError("PROVIDER_ENDPOINT_UNCONFIRMED");
    if (env[enabledVariable(pg)] !== "true") throw new NixasoftPgError("PROVIDER_DISABLED");
    const token = env[tokenVariable(pg)]?.trim();
    const hosts = (env.NIXASOFT_CHECKOUT_ALLOWED_HOSTS || "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
    if (!token || /replace|placeholder|example/i.test(token) || hosts.length === 0 || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
      throw new NixasoftPgError("PROVIDER_CONFIGURATION_ERROR");
    }
    return { token, hosts: new Set(hosts) };
  }

  async function initiate({ customer_name, customer_phone, customer_email, amount, redirect_url, requestId }) {
    const { token, hosts } = assertReady();
    const customer = [customer_name, customer_phone, customer_email];
    if (customer.some((value) => typeof value !== "string" || !value.trim()) || typeof amount !== "string" || !/^\d{1,10}\.\d{2}$/.test(amount) || typeof redirect_url !== "string" || !requestId) {
      throw new NixasoftPgError("PROVIDER_REQUEST_INVALID");
    }
    let redirect;
    try { redirect = new URL(redirect_url); } catch { throw new NixasoftPgError("PROVIDER_REQUEST_INVALID"); }
    if (redirect.protocol !== "https:") throw new NixasoftPgError("PROVIDER_REQUEST_INVALID");
    const payload = Object.fromEntries(definition.nameFields.map((field, index) => [field, customer[index]]));
    payload.amount = amount;
    payload[definition.redirectField] = redirect.toString();
    payload.requestId = requestId;

    let response;
    try {
      response = await fetchImpl(`${BASE_URL}${definition.suffix}`, {
        method: "POST", headers: { apiToken: token, "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs), redirect: "error",
      });
    } catch (error) {
      throw new NixasoftPgError(error?.name === "TimeoutError" || error?.name === "AbortError" ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR");
    }
    let body;
    try { body = await response.json(); } catch { throw new NixasoftPgError("PROVIDER_INVALID_RESPONSE"); }
    if (!response.ok) throw new NixasoftPgError("PROVIDER_REQUEST_FAILED");
    if (body?.statuscode !== "TXN") throw new NixasoftPgError(body?.statuscode === "TXF" ? "PROVIDER_REJECTED" : "PROVIDER_OUTCOME_UNKNOWN", body?.statuscode === "TXF" ? "TXF" : null);
    if (typeof body.order_id !== "string" || !body.order_id.trim() || typeof body.gateway_order_id !== "string" || !body.gateway_order_id.trim() ||
        body.requestId !== requestId || String(body.amount) !== amount || typeof body.payment_link !== "string" || !body.payment_link.trim()) {
      throw new NixasoftPgError("PROVIDER_INVALID_RESPONSE");
    }
    let checkout;
    try { checkout = new URL(body.payment_link); } catch { throw new NixasoftPgError("PROVIDER_INVALID_RESPONSE"); }
    if (checkout.protocol !== "https:" || !hosts.has(checkout.hostname.toLowerCase())) throw new NixasoftPgError("PROVIDER_CHECKOUT_HOST_REJECTED");
    return {
      orderId: body.order_id,
      gatewayOrderId: typeof body.gateway_order_id === "string" ? body.gateway_order_id : null,
      providerRequestId: typeof body.requestId === "string" ? body.requestId : null,
      providerAmount: body.amount ?? null,
      paymentUrl: checkout.toString(),
      providerResponse: body,
    };
  }

  return Object.freeze({ pg, classification: definition.class, endpoint: definition.suffix ? `${BASE_URL}${definition.suffix}` : null, assertReady, initiate });
}

export { BASE_URL, PROVIDERS, NixasoftPgError, createNixasoftPgProvider };
