// Silver 5 provider contract. Shared transport and validation are not duplicated.
import {
  createNixaPayinProvider,
  createValidation,
  makeProviderError,
  STATUSES,
} from "../shared/nixaPayin.client.js";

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

// A callback is an untrusted notification, not proof of payment. Do not register
// a public handler until provider transport/authentication/acknowledgement is known.
// A future handler must rate-limit, match a stored order and call checkStatus.
function parseSilverPg5CallbackHint(input) {
  const { fail, record, requestReference, text, money } = createValidation(
    makeProviderError(PG5_PROFILE),
  );
  const body = record(input, "INVALID_CALLBACK");
  if (!STATUSES.has(body.status)) fail("INVALID_CALLBACK_STATUS");
  return {
    requestId: requestReference(body.requestId),
    orderId: text(body.orderId, 255, "INVALID_CALLBACK"),
    amount: money(body.amount, { allowNumber: true }),
    reportedStatus: body.status,
  };
}

const createSilverPg5Provider = (options) =>
  createNixaPayinProvider(PG5_PROFILE, options);
export { createSilverPg5Provider, parseSilverPg5CallbackHint, SilverPg5Error };
