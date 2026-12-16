// Silver 2 provider contract (NIXA endpoint nixa-silver-3).
import { createNixaPayinProvider } from "../shared/nixaPayin.client.js";

class NixaPayinError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "NixaPayinError";
    this.code = code;
    this.details = details;
  }
}

const PG3_PROFILE = Object.freeze({
  endpoint: "nixa-silver-3",
  prefix: "PG3",
  ErrorType: NixaPayinError,
  enabledKey: "NIXASOFT_SILVER_PG_3_ENABLED",
  tokenKey: "NIXASOFT_SILVER_PG_3_API_TOKEN",
  hostsKey: "NIXASOFT_SILVER_PG_3_CHECKOUT_ALLOWED_HOSTS",
  statusService: "Silver-3",
  redirectField: "redirectUrl",
  checkoutField: "payment_link",
  alternateCheckoutField: "payment_url",
  allowMissingInitiationAmount: true,
  supportsTxf: false,
  returnUrlKey: "NIXASOFT_SILVER_PG_3_REDIRECT_URL",
  // Preserve the existing plain-loopback contract and HTTPS reference behavior.
  prepareReturnUrl(url, reference) {
    if (url.protocol === "http:") {
      url.search = "";
    } else {
      url.searchParams.set("requestId", reference);
    }
  },
});

const createSilverPg3Provider = (options) =>
  createNixaPayinProvider(PG3_PROFILE, options);
export { createSilverPg3Provider, NixaPayinError };
