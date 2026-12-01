function paymentGatewayOperationallyAvailable(gateway, env = process.env) {
  if (!gateway || !gateway.endpoint || Number(gateway.enabled ?? gateway.providerEnabled) !== 1 ||
      Number(gateway.callbackAuthConfirmed) !== 1) return false;
  const code = gateway.code ?? gateway.gatewayCode;
  // Only the fresh Silver PG 5 adapter is supported.
  if (code !== "SILVER_PG_5") return false;
  const tokenKey = "NIXASOFT_SILVER_PG_5_API_TOKEN";
  const enabledKey = "NIXASOFT_SILVER_PG_5_ENABLED";
  const token = env[tokenKey]?.trim();
  const hosts = (env.NIXASOFT_CHECKOUT_ALLOWED_HOSTS || "").split(",").map((host) => host.trim()).filter(Boolean);
  return env[enabledKey] === "true" && Boolean(token) && !/replace|placeholder|example/i.test(token) && hosts.length > 0;
}

export { paymentGatewayOperationallyAvailable };
