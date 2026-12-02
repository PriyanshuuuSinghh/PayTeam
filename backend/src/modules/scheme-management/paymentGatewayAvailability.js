import { createSilverPg5Provider } from "../payments/silver-pg/silverPg5.provider.js";
import { readCheckoutPolicy } from "../payments/silver-pg/pg5CheckoutPolicy.js";

function paymentGatewayOperationallyAvailable(gateway, env = process.env) {
  if (!gateway || gateway.endpoint !== "nixa-silver-5" || Number(gateway.enabled ?? gateway.providerEnabled) !== 1 ||
      (gateway.code ?? gateway.gatewayCode) !== "SILVER_PG_5" || env.PAYTEAM_SILVER_PG5_ROUTES_ENABLED !== "true") return false;
  // Authenticated status polling is the verification mechanism; no callback is registered.
  try { readCheckoutPolicy(env); createSilverPg5Provider({ env }).assertReady(); return true; }
  catch { return false; }
}

export { paymentGatewayOperationallyAvailable };
