import { getServiceDefinition } from "../schemes/serviceCatalogue.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";

const ADD_MONEY = "ADD_MONEY";
// Existing catalogue identifiers only; no transport or gateway execution.
const CATALOGUE_ENDPOINTS = Object.freeze({
  SILVER_PG_1: "nixa-silver-1", SILVER_PG_2: "nixa-silver-2",
  SILVER_PG_3: "nixa-silver-3", SILVER_PG_4: "nixa-silver-4",
  SILVER_PG_5: "nixa-silver-5", PREMIUM_PG_1: "premium-pg-1",
  PREMIUM_PG_2: "premium-pg-2", PREMIUM_PG_3: "premium-pg-3",
  PREMIUM_PG_4: "premium-pg-4",
});

function verifiedGatewayCode(serviceCode) {
  const code = getServiceDefinition(serviceCode)?.gateway;
  return code && Object.hasOwn(CATALOGUE_ENDPOINTS, code) ? code : null;
}

function serviceIntegration(serviceCode, gateway, env = process.env) {
  if (serviceCode === ADD_MONEY) return { gatewayCode: null, status: "managed_separately" };
  const gatewayCode = verifiedGatewayCode(serviceCode);
  if (!gatewayCode) return { gatewayCode: null, status: "unverified" };
  if (!gateway || gateway.code !== gatewayCode || !CATALOGUE_ENDPOINTS[gatewayCode] ||
      gateway.endpoint !== CATALOGUE_ENDPOINTS[gatewayCode]) {
    return { gatewayCode, status: "unregistered" };
  }
  const timeout = Number(env.NIXASOFT_TIMEOUT_MS || 15000);
  const configured = Number.isInteger(timeout) && timeout >= 1000 && timeout <= 60000 &&
    paymentGatewayOperationallyAvailable(gateway, env);
  // Pricing preparation is not permission to execute payments. Only the
  // registered Premium 3 gateway, explicitly disabled at both layers, may
  // be prepared before the provider's settlement contract is confirmed.
  const pricingPreparationAllowed = (gateway.enabled === 0 || gateway.enabled === "0") && (
    (gatewayCode === "PREMIUM_PG_3" && env.NIXASOFT_PREMIUM_PG3_ENABLED === "false") ||
    (gatewayCode === "SILVER_PG_1" && env.NIXASOFT_SILVER_PG_1_ENABLED === "false"));
  return { gatewayCode, status: configured ? "configured" : "unavailable",
    ...(pricingPreparationAllowed ? { pricingPreparationAllowed: true } : {}) };
}

function hasRegisteredIntegration({ status }) {
  return status === "configured" || status === "unavailable" || status === "managed_separately";
}

export { verifiedGatewayCode, serviceIntegration, hasRegisteredIntegration };
