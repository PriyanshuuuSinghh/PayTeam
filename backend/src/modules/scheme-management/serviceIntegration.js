import { PROVIDERS } from "../payments/nixasoftPgs.provider.js";
import { getServiceDefinition } from "../schemes/serviceCatalogue.js";
import { paymentGatewayOperationallyAvailable } from "./paymentGatewayAvailability.js";

const ADD_MONEY = "ADD_MONEY";

function verifiedGatewayCode(serviceCode) {
  const code = getServiceDefinition(serviceCode)?.gateway;
  return code && Object.hasOwn(PROVIDERS, code) ? code : null;
}

function serviceIntegration(serviceCode, gateway, env = process.env) {
  if (serviceCode === ADD_MONEY) return { gatewayCode: null, status: "managed_separately" };
  const gatewayCode = verifiedGatewayCode(serviceCode);
  if (!gatewayCode) return { gatewayCode: null, status: "unverified" };
  if (!gateway || gateway.code !== gatewayCode || !PROVIDERS[gatewayCode].suffix ||
      gateway.endpoint !== PROVIDERS[gatewayCode].suffix) {
    return { gatewayCode, status: "unregistered" };
  }
  const timeout = Number(env.NIXASOFT_TIMEOUT_MS || 15000);
  const configured = Number.isInteger(timeout) && timeout >= 1000 && timeout <= 60000 &&
    paymentGatewayOperationallyAvailable(gateway, env);
  return { gatewayCode, status: configured ? "configured" : "unavailable" };
}

function hasRegisteredIntegration({ status }) {
  return status === "configured" || status === "unavailable" || status === "managed_separately";
}

export { verifiedGatewayCode, serviceIntegration, hasRegisteredIntegration };
