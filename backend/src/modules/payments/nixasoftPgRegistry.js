import { PROVIDERS, createNixasoftPgProvider } from "./nixasoftPgs.provider.js";

const GATEWAY_CODES = Object.freeze(Object.keys(PROVIDERS));

/**
 * Creates one lazy adapter per configured NixaSoft PG. Adapters remain disabled
 * unless their own ENABLED flag, API token and checkout allowlist are configured.
 * The registry never falls back to another PG when a selected PG is unavailable.
 */
function createNixasoftPgRegistry(options = {}) {
  const providers = new Map(GATEWAY_CODES.map((code) => [
    code,
    createNixasoftPgProvider({ ...options, pg: code }),
  ]));

  function resolve(gatewayCode) {
    const provider = providers.get(gatewayCode);
    if (!provider) {
      const error = new Error("Selected payment gateway is not supported");
      error.code = "PAYMENT_GATEWAY_UNSUPPORTED";
      throw error;
    }
    return provider;
  }

  return Object.freeze({ resolve, gatewayCodes: GATEWAY_CODES });
}

export { GATEWAY_CODES, createNixasoftPgRegistry };
