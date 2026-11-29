function paymentGatewayOperationallyAvailable(gateway, env = process.env) {
  if (!gateway || !gateway.endpoint || Number(gateway.enabled ?? gateway.providerEnabled) !== 1 ||
      Number(gateway.callbackAuthConfirmed) !== 1) return false;
  const code = gateway.code ?? gateway.gatewayCode;
  const tokenKey = code === "PREMIUM_PG_3" ? "NIXASOFT_PREMIUM_PG3_API_TOKEN" : `NIXASOFT_${code}_API_TOKEN`;
  const enabledKey = code === "PREMIUM_PG_3" ? "NIXASOFT_PREMIUM_PG3_ENABLED" : `NIXASOFT_${code}_ENABLED`;
  const token = env[tokenKey]?.trim();
  const hosts = (env.NIXASOFT_CHECKOUT_ALLOWED_HOSTS || "").split(",").map((host) => host.trim()).filter(Boolean);
  return env[enabledKey] === "true" && Boolean(token) && !/replace|placeholder|example/i.test(token) && hosts.length > 0;
}

export { paymentGatewayOperationallyAvailable };
