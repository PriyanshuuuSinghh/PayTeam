import { BASE_URL, NixasoftPgError, createNixasoftPgProvider } from "./nixasoftPgs.provider.js";

const ENDPOINT = `${BASE_URL}premium-pg-3`;
const CAPABILITIES = Object.freeze({ payinStatusEnquiry: "unconfirmed", refunds: "unconfirmed", authenticatedCallbacks: "unconfirmed", instantSettlement: "unconfirmed" });

function createPremiumPg3Provider(options = {}) {
  const provider = createNixasoftPgProvider({ ...options, pg: "PREMIUM_PG_3" });
  async function initiate(request) {
    const result = await provider.initiate(request);
    return { ...result, orderId: result.orderId, paymentUrl: result.paymentUrl };
  }
  async function checkStatus() { throw new NixasoftPgError("PROVIDER_CAPABILITY_UNCONFIRMED"); }
  return Object.freeze({ assertReady: provider.assertReady, initiate, checkStatus, capabilities: CAPABILITIES });
}

export { ENDPOINT, CAPABILITIES, NixasoftPgError as PremiumPg3Error, createPremiumPg3Provider };
