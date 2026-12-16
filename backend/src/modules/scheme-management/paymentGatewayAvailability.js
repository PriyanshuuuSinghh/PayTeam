import { getPayinGateway, gatewayReady } from "../payments/payin/payinGateways.js";
function paymentGatewayOperationallyAvailable(gateway, env = process.env) {
  const profile = getPayinGateway(gateway?.code ?? gateway?.gatewayCode);
  return Boolean(
    profile &&
    gateway.endpoint === profile.endpoint &&
    Number(gateway.enabled ?? gateway.providerEnabled) === 1 &&
    gatewayReady(profile.code, env),
  );
}
export { paymentGatewayOperationallyAvailable };
