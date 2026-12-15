// NIXA Silver 2: initiation contract observed on nixa-silver-2.
import { createNixaPayinProvider } from "../shared/nixaPayin.client.js";

class SilverPg2Error extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "SilverPg2Error";
    this.code = code;
    this.details = details;
  }
}

const PG2_PROFILE = Object.freeze({
  endpoint: "nixa-silver-2",
  prefix: "PG2",
  ErrorType: SilverPg2Error,
  enabledKey: "NIXASOFT_SILVER_PG_2_ENABLED",
  tokenKey: "NIXASOFT_SILVER_PG_2_API_TOKEN",
  hostsKey: "NIXASOFT_SILVER_PG_2_CHECKOUT_ALLOWED_HOSTS",
  statusServiceKey: "NIXASOFT_SILVER_PG_2_STATUS_SERVICE",
  redirectField: "redirect_url",
  checkoutField: "payment_link",
  supportsTxf: false,
  returnUrlKey: "NIXASOFT_SILVER_PG_2_REDIRECT_URL",
  // Preserve the exact configured URL; recover the order by its stored reference.
  // Do not append unverified query parameters to the provider's return URL.
  prepareReturnUrl() {},
});

const createSilverPg2Provider = (options) =>
  createNixaPayinProvider(PG2_PROFILE, options);
export { createSilverPg2Provider, SilverPg2Error };
