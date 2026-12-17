import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hasRegisteredIntegration,
  serviceIntegration,
  verifiedGatewayCode,
} from "../src/modules/scheme-management/serviceIntegration.js";
import { parseServiceOptions } from "../src/modules/scheme-management/schemeManagement.validator.js";

const gateway = {
  code: "PREMIUM_PG_3",
  endpoint: "premium-pg-3",
  enabled: 1,
  callbackAuthConfirmed: 1,
};
const configured = {
  NIXASOFT_PREMIUM_PG3_ENABLED: "true",
  NIXASOFT_PREMIUM_PG3_API_TOKEN: "unit-test-token",
  NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
};

test("only explicit, verified catalogue gateway mappings are accepted", () => {
  assert.equal(verifiedGatewayCode("Diamond 4"), "PREMIUM_PG_3");
  for (const [service, code] of Object.entries({
    "Silver 1": "SILVER_PG_1",
    "Diamond 3": "SILVER_PG_2",
    "Silver 2": "SILVER_PG_3",
    "Silver 5": "SILVER_PG_5",
  })) {
    assert.equal(verifiedGatewayCode(service), code);
  }
  for (const service of [
    "Platinum 2",
    "Premium 6",
    "PREMIUM_PG_3",
    "Silver 4",
    "Premium 5",
  ]) {
    assert.deepEqual(serviceIntegration(service, gateway, configured), {
      status: "unverified",
      gatewayCode: null,
    });
  }
  assert.deepEqual(serviceIntegration("BBPS", gateway, configured), { status: "pricing_only", gatewayCode: null, fetchStatus: "disabled", paymentConfigured: false });
  assert.equal(verifiedGatewayCode("BBPS"), null);
  assert.deepEqual(serviceIntegration("ADD_MONEY", gateway, configured), {
    status: "managed_separately",
    gatewayCode: null,
  });
  assert.equal(
    serviceIntegration("Diamond 4", null, configured).status,
    "unregistered",
  );
  assert.equal(
    serviceIntegration(
      "Diamond 4",
      { ...gateway, endpoint: "nixa-silver-1" },
      configured,
    ).status,
    "unregistered",
  );
});

test("registered gateways remain assignable for inactive setup when runtime configuration is unavailable", () => {
  const candidates = [
    serviceIntegration("Diamond 4", { ...gateway, enabled: 0 }, configured),
    serviceIntegration(
      "Diamond 4",
      { ...gateway, callbackAuthConfirmed: 0 },
      configured,
    ),
    serviceIntegration("Diamond 4", gateway, {}),
    serviceIntegration("Diamond 4", gateway, {
      ...configured,
      NIXASOFT_TIMEOUT_MS: "999",
    }),
  ];
  assert.ok(
    candidates.every(
      (integration) =>
        integration.status === "unavailable" &&
        hasRegisteredIntegration(integration),
    ),
  );
  assert.equal(
    serviceIntegration("Diamond 4", gateway, configured).status,
    "unavailable",
  );
  assert.equal(
    hasRegisteredIntegration(
      serviceIntegration("Silver 1", gateway, configured),
    ),
    false,
  );
  assert.equal(
    serviceIntegration(
      "Silver 5",
      { ...gateway, code: "SILVER_PG_5", endpoint: null },
      configured,
    ).status,
    "unregistered",
  );
});

test("Silver PG 5 and PG 3 require their own explicit runtime configuration", () => {
  const silver = { ...gateway, code: "SILVER_PG_5", endpoint: "nixa-silver-5" };
  const env = {
    NIXASOFT_SILVER_PG_5_ENABLED: "true",
    NIXASOFT_SILVER_PG_5_API_TOKEN: "unit-test-token", NIXASOFT_SILVER_PG_5_BASIC_AUTH: "Basic dGVzdDp0ZXN0",
    NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
    NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/invoice",
    NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "Silver-5",
    PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "true",
    PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PG5_MIN_AMOUNT: "10",
    PAYTEAM_PG5_MAX_AMOUNT: "1000",
    PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24",
    PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"synthetic-upi":"UPI"}',
  };
  assert.equal(
    serviceIntegration("Silver 5", silver, env).status,
    "configured",
  );
  assert.equal(
    serviceIntegration("Silver 5", silver, {}).status,
    "unavailable",
  );
  assert.equal(serviceIntegration("Silver 5", { ...silver, enabled: 0 }, env).reason, "gateway_disabled");
  assert.equal(serviceIntegration("Silver 5", silver, {}).reason, "routes_disabled");
  assert.equal(serviceIntegration("Silver 5", silver, { ...env, NIXASOFT_SILVER_PG_5_API_TOKEN: "" }).reason, "provider_configuration");
  assert.equal(serviceIntegration("Silver 5", silver, { ...env, PAYTEAM_PG5_MAX_AMOUNT: "50" }).reason, "checkout_policy");
  const pg3 = { ...silver, code: "SILVER_PG_3", endpoint: "nixa-silver-3" };
  assert.equal(serviceIntegration("Silver 2", pg3, env).status, "unavailable");
  const pg3env = {
    ...env,
    NIXASOFT_SILVER_PG_3_ENABLED: "true",
    NIXASOFT_SILVER_PG_3_API_TOKEN: "synthetic-pg3-token",
    NIXASOFT_SILVER_PG_3_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
    PAYTEAM_PG3_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PG3_MIN_AMOUNT: "10",
    PAYTEAM_PG3_MAX_AMOUNT: "1000",
    PAYTEAM_PG3_T1_MIN_DELAY_HOURS: "24",
    PAYTEAM_PG3_PROVIDER_MODE_MAP: '{"synthetic-upi":"UPI"}',
  };
  assert.equal(
    serviceIntegration("Silver 2", pg3, pg3env).status,
    "configured",
  );
  assert.equal(
    serviceIntegration("Silver 3", pg3, pg3env).status,
    "unverified",
  );
  assert.equal(
    serviceIntegration("Diamond 4", gateway, configured).status,
    "unavailable",
  );
});

test("catalogue searches retain existing bounded pagination and reject invalid filters", () => {
  assert.deepEqual(
    parseServiceOptions({
      view: "catalogue",
      search: " Diamond ",
      limit: "8",
      offset: "0",
    }),
    { catalogue: true, search: "Diamond", limit: 8, offset: 0 },
  );
  assert.equal(parseServiceOptions({}).catalogue, false);
  for (const query of [
    { view: "unknown" },
    { search: ["one", "two"] },
    { search: "x".repeat(81) },
    { offset: "-1" },
  ]) {
    assert.throws(() => parseServiceOptions(query), { statusCode: 400 });
  }
});

test("Premium 3 pricing preparation requires its registered gateway and explicit disablement at both layers", () => {
  const env = { NIXASOFT_PREMIUM_PG3_ENABLED: "false" };
  const disabled = { ...gateway, enabled: 0 };
  assert.deepEqual(serviceIntegration("Diamond 4", disabled, env), {
    gatewayCode: "PREMIUM_PG_3",
    status: "unavailable",
    reason: "gateway_disabled",
    pricingPreparationAllowed: true,
  });
  for (const integration of [
    serviceIntegration("Diamond 4", gateway, env),
    serviceIntegration("Diamond 4", disabled, {}),
    serviceIntegration("Diamond 4", disabled, {
      NIXASOFT_PREMIUM_PG3_ENABLED: "true",
    }),
    serviceIntegration("Diamond 4", { ...disabled, endpoint: "wrong" }, env),
    serviceIntegration(
      "Silver 5",
      { code: "SILVER_PG_5", endpoint: "nixa-silver-5", enabled: 0 },
      env,
    ),
  ]) {
    assert.notEqual(integration.pricingPreparationAllowed, true);
  }
});

test("Silver 1 pricing preparation depends on database checkout disablement, not provider env switch", () => {
  const pg1 = { code: "SILVER_PG_1", endpoint: "nixa-silver-1", enabled: 0 };
  for (const env of [
    { NIXASOFT_SILVER_PG_1_ENABLED: "false" },
    { NIXASOFT_SILVER_PG_1_ENABLED: "true" },
    {},
  ]) {
    const result = serviceIntegration("Silver 1", pg1, env);
    assert.equal(result.pricingPreparationAllowed, true);
    assert.equal(result.status, "unavailable");
    assert.notEqual(
      serviceIntegration("Silver 1", { ...pg1, enabled: 1 }, env)
        .pricingPreparationAllowed,
      true,
    );
    assert.notEqual(
      serviceIntegration("Silver 1", { ...pg1, endpoint: "wrong" }, env)
        .pricingPreparationAllowed,
      true,
    );
  }
});

test("BBPS fetch configuration does not imply payment readiness or reveal secrets", () => {
  const env = { BBPS_READ_ENABLED: "true", INSPAY_USERNAME: "fixture", INSPAY_TOKEN: "private" };
  assert.equal(serviceIntegration("BBPS", null, env).fetchStatus, "binding_secret");
  env.BBPS_FETCH_BINDING_SECRET = "a".repeat(64);
  assert.deepEqual(serviceIntegration("BBPS", null, env), {
    gatewayCode: null, status: "pricing_only", fetchStatus: "configured", paymentConfigured: false,
  });
  env.INSPAY_TIMEOUT_MS = "0";
  assert.equal(serviceIntegration("BBPS", null, env).fetchStatus, "provider_configuration");
});
