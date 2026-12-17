import { parsePaise } from "../money.js";
// Server-owned registry. Only implemented, verified API profiles belong here.
import { createSilverPg1Provider } from "./providers/pg1.provider.js";
import { createSilverPg5Provider } from "./providers/pg5.provider.js";
import { createSilverPg2Provider } from "./providers/pg2.provider.js";
import { createSilverPg3Provider } from "./providers/pg3.provider.js";
import { createPremiumPg3Provider } from "./providers/premiumPg3.provider.js";
import {
  readGatewayCheckoutPolicy,
  assertMappedMethods,
  isProductionPaymentRuntime,
} from "./checkoutPolicy.js";
import { PAYIN_OPERATOR_CODES } from "../../schemes/serviceCatalogue.js";
const definitions = Object.freeze({
  SILVER_PG_1: Object.freeze({
    code: "SILVER_PG_1",
    service: "Silver 1",
    displayName: "Nixa Silver 1",
    endpoint: "nixa-silver-1",
    prefix: "PG1",
    provider: createSilverPg1Provider,
  }),
  SILVER_PG_5: Object.freeze({
    code: "SILVER_PG_5",
    service: "Silver 5",
    displayName: "Nixa Silver 5",
    endpoint: "nixa-silver-5",
    prefix: "PG5",
    provider: createSilverPg5Provider,
  }),
  // Pricing uses the existing catalogue service; display name is independent.
  SILVER_PG_2: Object.freeze({
    code: "SILVER_PG_2",
    service: "Diamond 3",
    displayName: "Nixa Silver 2",
    endpoint: "nixa-silver-2",
    prefix: "PG2",
    provider: createSilverPg2Provider,
  }),
  SILVER_PG_3: Object.freeze({
    code: "SILVER_PG_3",
    service: "Silver 2",
    displayName: "Nixa Silver 3",
    endpoint: "nixa-silver-3",
    prefix: "PG3",
    provider: createSilverPg3Provider,
  }),
  PREMIUM_PG_3: Object.freeze({
    code: "PREMIUM_PG_3",
    checkoutPaused: true,
    service: "Diamond 4",
    displayName: "Nixa Premium 3",
    endpoint: "premium-pg-3",
    prefix: "PREMIUM_PG3",
    provider: createPremiumPg3Provider,
  }),
});
const gatewayCodes = Object.freeze(Object.keys(definitions));
function getPayinGateway(code) {
  return typeof code === "string" && Object.hasOwn(definitions, code)
    ? definitions[code]
    : null;
}
// Keep existing PG5 policy keys intact; each other gateway has independent settings.
function payinPolicyEnv(code, env = process.env) {
  const gateway = getPayinGateway(code);
  if (!gateway) throw new Error("Unsupported payment gateway");
  if (gateway.prefix === "PG5") return env;
  const keys = [
    "CHECKOUT_METHODS_CONFIRMED",
    "UNIFORM_OPERATOR_CODES",
    "MIN_AMOUNT",
    "MAX_AMOUNT",
    "T1_MIN_DELAY_HOURS",
    "PROVIDER_MODE_MAP",
  ];
  return Object.fromEntries(
    keys.map((key) => [
      "PAYTEAM_PG5_" + key,
      env["PAYTEAM_" + gateway.prefix + "_" + key],
    ]),
  );
}
// Application-level minimum for new Add Money orders; retain any higher
// provider-specific minimum. Do not modify the caller's environment or turn
// missing/invalid provider configuration into a valid policy.
function withPayinMinimum(env = process.env) {
  const effective = { ...env };
  for (const code of gatewayCodes) {
    const key = "PAYTEAM_" + getPayinGateway(code).prefix + "_MIN_AMOUNT";
    try {
      if (parsePaise(effective[key]) < 10000n) effective[key] = "100.00";
    } catch {
      /* existing policy validation rejects missing or invalid values */
    }
  }
  return effective;
}

function payinRoutesEnabled(env = process.env) {
  return (
    env.PAYTEAM_PAYIN_ROUTES_ENABLED === "true" ||
    env.PAYTEAM_SILVER_PG5_ROUTES_ENABLED === "true"
  );
}
// Safe admin diagnostics. Never return the policy, credentials or provider errors.
function checkoutReadiness(code, env = process.env) {
  const gateway = getPayinGateway(code);
  if (!gateway) return { reason: "unknown_gateway" };
  if (gateway.checkoutPaused) return { reason: "checkout_paused" };
  if (!payinRoutesEnabled(env)) return { reason: "routes_disabled" };
  let policy;
  try {
    policy = readGatewayCheckoutPolicy(code, env, payinPolicyEnv(code, env));
    if (policy.t1MinimumDelayHours !== 24) return { reason: "settlement_delay" };
  } catch {
    return { reason: "checkout_policy" };
  }
  try {
    gateway.provider({ env }).assertReady();
    return { policy };
  } catch {
    return { reason: "provider_configuration" };
  }
}
function gatewayReady(code, env = process.env) {
  return Boolean(checkoutReadiness(code, env).policy);
}
// Independent pricing may only use the five real, explicitly confirmed methods.
function independentGatewayReady(code, env = process.env) {
  const { policy } = checkoutReadiness(code, env);
  if (!policy) return false;
  try {
    if (policy.uniformOperatorCodes || policy.deferredMethodVerification)
      return false;
    assertMappedMethods(
      PAYIN_OPERATOR_CODES.map((code) => ({ operator: { code } })),
      policy,
    );
    return true;
  } catch {
    return false;
  }
}
// Startup/preflight uses the same readiness policy as customer checkout. Do
// not require initiation credentials for disabled or paused gateways: existing
// orders may still require status-only verification.
function assertProductionPayinConfiguration(env = process.env) {
  if (!isProductionPaymentRuntime(env)) return;
  const silverGateways = gatewayCodes.filter(code => !definitions[code].checkoutPaused);
  const flags = [
    "PAYTEAM_PAYIN_ROUTES_ENABLED",
    "PAYTEAM_SILVER_PG5_ROUTES_ENABLED",
    "PAYTEAM_PAYIN_CALLBACKS_ENABLED",
    ...silverGateways.map(code => "NIXASOFT_" + code + "_ENABLED"),
  ];
  for (const name of flags) {
    if (env[name] !== undefined && !["", "true", "false"].includes(env[name]))
      throw new Error(name + " must be true or false");
  }
  if (env.PAYTEAM_PAYIN_CALLBACKS_ENABLED === "true")
    throw new Error("Unsigned pay-in callback receipt must be disabled in production");
  if (!payinRoutesEnabled(env)) return;
  const effective = withPayinMinimum(env);
  for (const code of silverGateways) {
    if (env["NIXASOFT_" + code + "_ENABLED"] !== "true") continue;
    if (!independentGatewayReady(code, effective))
      throw new Error(code + " is enabled but its production checkout configuration is incomplete or invalid");
  }
}

export {
  assertProductionPayinConfiguration,
  withPayinMinimum,
  gatewayCodes,
  getPayinGateway,
  payinPolicyEnv,
  payinRoutesEnabled,
  gatewayReady,
  checkoutReadiness,
  independentGatewayReady,
};
