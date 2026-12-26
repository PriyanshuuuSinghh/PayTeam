import { DMT } from "./transferPricing.js";
import { verifiedGatewayCode } from "./serviceRegistry.js";
import {
  getPayinGateway,
  independentGatewayReady,
} from "../payments/payin/payinGateways.js";
import { nixaBbpsConfigured } from "../payments/bbps/nixaBbps.client.js";
import { BBPS_SERVICE_CODES, BBPS_2_SERVICE_CODE } from "../payments/bbps/bbpsPricing.js";
import { inspayConfigured } from "../payments/bbps/inspay.client.js";
import { readBbpsPaymentPolicy } from "../payments/bbps/bbpsPaymentPolicy.js";
import { gatewayBlocker } from "./paymentGatewayAvailability.js";

const ADD_MONEY = "ADD_MONEY";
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
  if (BBPS_SERVICE_CODES.includes(serviceCode)) {
    const nixa = serviceCode === BBPS_2_SERVICE_CODE;
    const fetchStatus =
      env[nixa ? "BBPS_2_READ_ENABLED" : "BBPS_READ_ENABLED"] !== "true"
        ? "disabled"
        : !(nixa ? nixaBbpsConfigured(env) : inspayConfigured(env))
          ? "provider_configuration"
          : !/^[a-fA-F0-9]{64}$/.test(env.BBPS_FETCH_BINDING_SECRET ?? "")
            ? "binding_secret"
            : "configured";
    let paymentConfigured = false;
    if (!nixa && fetchStatus === "configured") {
      try {
        readBbpsPaymentPolicy(env);
        paymentConfigured = true;
      } catch {
        // Bill lookup may be configured independently of live payments.
      }
    }
    return {
      gatewayCode: null,
      status: "pricing_only",
      fetchStatus,
      paymentConfigured,
    };
  }
  if (serviceCode === DMT) return { gatewayCode: null, status: "pricing_only" };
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
  const reason = gatewayBlocker(gateway, env);
  return {
    gatewayCode,
    status: reason ? "unavailable" : "configured",
    ...(reason ? { reason } : {}),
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
