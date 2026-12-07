import { getServiceDefinition } from "../schemes/serviceCatalogue.js";
import { getPayinGateway } from "../payments/payinGateways.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";

const ADD_MONEY = "ADD_MONEY";
// Only catalogue mappings backed by the actual executable provider registry.
function verifiedGatewayCode(serviceCode) {
  const code = getServiceDefinition(serviceCode)?.gateway;
  const profile = getPayinGateway(code);
  return profile?.service === serviceCode ? profile.code : null;
}

function serviceIntegration(serviceCode, gateway, env = process.env) {
  if (serviceCode === ADD_MONEY) return { gatewayCode: null, status: "managed_separately" };
  const gatewayCode = verifiedGatewayCode(serviceCode);
  if (!gatewayCode) return { gatewayCode: null, status: "unverified" };
  if (!gateway || gateway.code !== gatewayCode ||
      gateway.endpoint !== getPayinGateway(gatewayCode).endpoint) {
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
