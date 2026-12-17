import {
  getPayinGateway,
  checkoutReadiness,
  withPayinMinimum,
} from "../payments/payin/payinGateways.js";

export function gatewayBlocker(gateway, env = process.env) {
  const profile = getPayinGateway(gateway?.code ?? gateway?.gatewayCode);
  if (!profile || gateway.endpoint !== profile.endpoint) return "registration";
  if (Number(gateway.enabled ?? gateway.providerEnabled) !== 1)
    return "gateway_disabled";
  return checkoutReadiness(profile.code, withPayinMinimum(env)).reason ?? null;
}

export function paymentGatewayOperationallyAvailable(
  gateway,
  env = process.env,
) {
  return gatewayBlocker(gateway, env) === null;
}
