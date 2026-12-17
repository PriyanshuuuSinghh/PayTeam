// Silver 5 provider contract. Shared transport and validation are not duplicated.
import { createNixaPayinProvider } from "../nixaPayin.client.js";

class SilverPg5Error extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "SilverPg5Error";
    this.code = code;
    this.details = details;
  }
}

const PG5_PROFILE = Object.freeze({
  endpoint: "nixa-silver-5",
  prefix: "PG5",
  ErrorType: SilverPg5Error,
  enabledKey: "NIXASOFT_SILVER_PG_5_ENABLED",
  tokenKey: "NIXASOFT_SILVER_PG_5_API_TOKEN",
  hostsKey: "NIXASOFT_CHECKOUT_ALLOWED_HOSTS",
  statusServiceKey: "NIXASOFT_SILVER_PG_5_STATUS_SERVICE",
  redirectField: "redirectUrl",
  checkoutField: "payment_link",
  basicAuthKey: "NIXASOFT_SILVER_PG_5_BASIC_AUTH",
  gatewayOrderReference: true,
  supportsTxf: true,
  prepareReturnUrl(url, reference) {
    url.searchParams.set("requestId", reference);
  },
});

const createSilverPg5Provider = (options) =>
  createNixaPayinProvider(PG5_PROFILE, options);
export { createSilverPg5Provider, SilverPg5Error };
