import { DMT } from "./transferPricing.js";
import { getServiceDefinition } from "../schemes/serviceCatalogue.js";
import {
  getPayinGateway,
  independentGatewayReady,
} from "../payments/payin/payinGateways.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";

const ADD_MONEY = "ADD_MONEY";
// Only catalogue mappings backed by the actual executable provider registry.
function verifiedGatewayCode(serviceCode) {
  const code = getServiceDefinition(serviceCode)?.gateway;
  const profile = getPayinGateway(code);
  return profile?.service === serviceCode ? profile.code : null;
}

// Database checkout disablement is sufficient for Silver 1 pricing preparation.
// The environment switch controls provider transport, not admin configuration.
function pricingPreparationAllowed(
  gatewayCode,
  gatewayEnabled,
  env = process.env,
) {
  return (
    (gatewayEnabled === 0 || gatewayEnabled === "0") &&
    (gatewayCode === "SILVER_PG_1" ||
      (gatewayCode === "PREMIUM_PG_3" &&
        env.NIXASOFT_PREMIUM_PG3_ENABLED === "false"))
  );
}

// Only Silver 1 is newly provisioned by this workflow. Other gateways retain
// their existing technical switches. Unapproved activation is development only.
function silver1ActivationReady(gatewayEnabled, env = process.env) {
  return (
    (gatewayEnabled === 0 || gatewayEnabled === "0") &&
    (env.NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED === "true" ||
      (env.APP_ENV === "development" &&
        (env.NODE_ENV === undefined || env.NODE_ENV === "development") &&
        env.PAYTEAM_PG1_CALLBACK_PRICING === "true")) &&
    independentGatewayReady("SILVER_PG_1", env)
  );
}

function serviceIntegration(serviceCode, gateway, env = process.env) {
  if (serviceCode === DMT || serviceCode === "BBPS") return { gatewayCode: null, status: "pricing_only" };
  if (serviceCode === ADD_MONEY)
    return { gatewayCode: null, status: "managed_separately" };
  const gatewayCode = verifiedGatewayCode(serviceCode);
  if (!gatewayCode) return { gatewayCode: null, status: "unverified" };
  if (
    !gateway ||
    gateway.code !== gatewayCode ||
    gateway.endpoint !== getPayinGateway(gatewayCode).endpoint
  ) {
    return { gatewayCode, status: "unregistered" };
  }
  const timeout = Number(env.NIXASOFT_TIMEOUT_MS || 15000);
  const configured =
    Number.isInteger(timeout) &&
    timeout >= 1000 &&
    timeout <= 60000 &&
    paymentGatewayOperationallyAvailable(gateway, env);
  return {
    gatewayCode,
    status: configured ? "configured" : "unavailable",
    ...(pricingPreparationAllowed(gatewayCode, gateway.enabled, env)
      ? { pricingPreparationAllowed: true }
      : {}),
    ...(gatewayCode === "SILVER_PG_1" &&
    silver1ActivationReady(gateway.enabled, env)
      ? { activationReady: true }
      : {}),
  };
}

function hasRegisteredIntegration({ status }) {
  return (
    status === "configured" ||
    status === "unavailable" ||
    status === "managed_separately" ||
    status === "pricing_only"
  );
}

export {
  verifiedGatewayCode,
  serviceIntegration,
  hasRegisteredIntegration,
  pricingPreparationAllowed,
  silver1ActivationReady,
};
