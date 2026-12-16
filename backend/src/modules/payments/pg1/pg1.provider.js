// Silver 1: observed successful NIXA initiation uses redirectUrl and payment_link.
import { createNixaPayinProvider } from "../shared/nixaPayin.client.js";
class SilverPg1Error extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "SilverPg1Error";
    this.code = code;
    this.details = details;
  }
}
const profile = Object.freeze({
  endpoint: "nixa-silver-1",
  prefix: "PG1",
  ErrorType: SilverPg1Error,
  enabledKey: "NIXASOFT_SILVER_PG_1_ENABLED",
  tokenKey: "NIXASOFT_SILVER_PG_1_API_TOKEN",
  hostsKey: "NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS",
  statusServiceKey: "NIXASOFT_SILVER_PG_1_STATUS_SERVICE",
  redirectField: "redirectUrl",
  checkoutField: "payment_link",
  returnStatusUrls: true,
  supportsTxf: false,
  returnUrlKey: "NIXASOFT_SILVER_PG_1_REDIRECT_URL",
  // Preserve the configured return URL as in the observed request.
  prepareReturnUrl() {},
});
const createSilverPg1Provider = (options) =>
  createNixaPayinProvider(profile, options);
export { createSilverPg1Provider, SilverPg1Error };
