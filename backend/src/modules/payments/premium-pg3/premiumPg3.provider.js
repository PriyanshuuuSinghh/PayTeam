// NIXA Premium PG3 / Cashfree. Initiation-only contract from supplied documentation.
import { createNixaPayinProvider } from "../shared/nixaPayin.client.js";
import { premiumDevelopmentCheckout } from "../shared/checkoutPolicy.js";

class PremiumPg3Error extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "PremiumPg3Error";
    this.code = code;
    this.details = details;
  }
}

const PROFILE = Object.freeze({
  endpoint: "premium-pg-3",
  prefix: "PREMIUM_PG3",
  ErrorType: PremiumPg3Error,
  enabledKey: "NIXASOFT_PREMIUM_PG3_ENABLED",
  tokenKey: "NIXASOFT_PREMIUM_PG3_API_TOKEN",
  hostsKey: "NIXASOFT_PREMIUM_PG3_CHECKOUT_ALLOWED_HOSTS",
  statusServiceKey: "NIXASOFT_PREMIUM_PG3_STATUS_SERVICE",
  returnUrlKey: "NIXASOFT_PREMIUM_PG3_REDIRECT_URL",
  customerFields: Object.freeze({
    name: "customer_name",
    phone: "customer_phone",
    email: "customer_email",
  }),
  redirectField: "redirect_url",
  checkoutField: "payment_url",
  allowMissingInitiationAmount: true,
  // TXF response shape and terminal semantics have not been independently verified.
  supportsTxf: false,
  prepareReturnUrl() {},
});

function createPremiumPg3Provider({
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const client = createNixaPayinProvider(PROFILE, { env, fetchImpl });
  function assertReady() {
    if (premiumDevelopmentCheckout(env)) client.assertInitiationReady();
    else client.assertReady();
    if (!env.NIXASOFT_PREMIUM_PG3_REDIRECT_URL?.trim())
      throw new PremiumPg3Error("PREMIUM_PG3_RETURN_URL_REQUIRED");
    // Explicit merchant/provider approval of the shared status and settlement contract.
    if (
      !premiumDevelopmentCheckout(env) &&
      env.NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED !== "true"
    )
      throw new PremiumPg3Error("PREMIUM_PG3_SETTLEMENT_UNCONFIRMED");
  }
  return Object.freeze({
    assertReady,
    canVerify: () =>
      env.NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED === "true" &&
      Boolean(env.NIXASOFT_PREMIUM_PG3_STATUS_SERVICE?.trim()),
    async initiate(input) {
      assertReady();
      return client.initiate(input);
    },
    // Existing orders remain queryable when new initiations are disabled.
    async checkStatus(input) {
      if (env.NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED !== "true")
        throw new PremiumPg3Error("PREMIUM_PG3_SETTLEMENT_UNCONFIRMED");
      return client.checkStatus(input);
    },
  });
}
export { createPremiumPg3Provider, PremiumPg3Error };
