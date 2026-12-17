import { withPayinMinimum } from "../src/modules/payments/payin/payinGateways.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getPayinGateway,
  assertProductionPayinConfiguration,
  gatewayReady,
  payinPolicyEnv,
} from "../src/modules/payments/payin/payinGateways.js";
const env = {
  PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "true",
  NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/invoice",
  NIXASOFT_SILVER_PG_5_ENABLED: "true",
  NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-pg5-token", NIXASOFT_SILVER_PG_5_BASIC_AUTH: "Basic dGVzdDp0ZXN0",
  NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
  NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "Silver-5",
  PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
  PAYTEAM_PG5_MIN_AMOUNT: "10",
  PAYTEAM_PG5_MAX_AMOUNT: "5000",
  PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24",
  PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"UPI":"UPI"}',
};
const pg3 = {
  ...env,
  NIXASOFT_SILVER_PG_3_ENABLED: "true",
  NIXASOFT_SILVER_PG_3_API_TOKEN: "synthetic-pg3-token",
  NIXASOFT_SILVER_PG_3_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
  PAYTEAM_PG3_CHECKOUT_METHODS_CONFIRMED: "true",
  PAYTEAM_PG3_MIN_AMOUNT: "20",
  PAYTEAM_PG3_MAX_AMOUNT: "1000",
  PAYTEAM_PG3_T1_MIN_DELAY_HOURS: "24",
  PAYTEAM_PG3_PROVIDER_MODE_MAP: '{"CARD":"VISA"}',
};
test("only server-owned implemented gateway identities can be selected", () => {
  assert.equal(getPayinGateway("SILVER_PG_3").service, "Silver 2");
  assert.equal(getPayinGateway("SILVER_PG_2").endpoint, "nixa-silver-2");
  assert.equal(getPayinGateway("SILVER_PG_2").service, "Diamond 3");
  assert.equal(getPayinGateway("SILVER_PG_2").displayName, "Nixa Silver 2");
  assert.equal(getPayinGateway("SILVER_PG_3").displayName, "Nixa Silver 3");
  assert.equal(getPayinGateway("SILVER_PG_5").displayName, "Nixa Silver 5");
  for (const code of ["__proto__", "SILVER_PG_4", ["SILVER_PG_3"], null, {}])
    assert.equal(getPayinGateway(code), null);
});
test("PG3 cannot fall back to PG5 credentials or policy; disabled gateways stay unavailable", () => {
  assert.equal(gatewayReady("SILVER_PG_5", env), true);
  assert.equal(gatewayReady("SILVER_PG_3", env), false);
  assert.equal(gatewayReady("SILVER_PG_3", pg3), true);
  assert.equal(
    gatewayReady("SILVER_PG_3", { ...pg3, NIXASOFT_SILVER_PG_3_API_TOKEN: "" }),
    false,
  );
  assert.equal(
    gatewayReady("SILVER_PG_3", { ...pg3, PAYTEAM_PG3_PROVIDER_MODE_MAP: "" }),
    false,
  );
  assert.equal(
    gatewayReady("SILVER_PG_3", {
      ...pg3,
      NIXASOFT_SILVER_PG_3_ENABLED: "false",
    }),
    false,
  );
  assert.equal(
    gatewayReady("SILVER_PG_3", {
      ...pg3,
      PAYTEAM_PG3_T1_MIN_DELAY_HOURS: "1",
    }),
    false,
  );
  assert.equal(payinPolicyEnv("SILVER_PG_3", pg3).PAYTEAM_PG5_MIN_AMOUNT, "20");
  assert.equal(payinPolicyEnv("SILVER_PG_5", pg3).PAYTEAM_PG5_MIN_AMOUNT, "10");
});

test("PG2 has its own credentials, policy and observed status service", () => {
  const pg2 = {
    ...pg3,
    NIXASOFT_SILVER_PG_2_ENABLED: "true",
    NIXASOFT_SILVER_PG_2_API_TOKEN: "synthetic-pg2-token",
    NIXASOFT_SILVER_PG_2_CHECKOUT_ALLOWED_HOSTS: "coastlinknx.in",
    NIXASOFT_SILVER_PG_2_STATUS_SERVICE: "Silver-3",
    PAYTEAM_PG2_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PG2_MIN_AMOUNT: "1000",
    PAYTEAM_PG2_MAX_AMOUNT: "5000",
    PAYTEAM_PG2_T1_MIN_DELAY_HOURS: "24",
    PAYTEAM_PG2_PROVIDER_MODE_MAP: '{"UPI":"UPI"}',
  };
  assert.equal(gatewayReady("SILVER_PG_2", pg3), false);
  assert.equal(gatewayReady("SILVER_PG_2", pg2), true);
  assert.equal(
    gatewayReady("SILVER_PG_2", { ...pg2, NIXASOFT_SILVER_PG_2_API_TOKEN: "" }),
    false,
  );
  assert.equal(
    gatewayReady("SILVER_PG_2", {
      ...pg2,
      NIXASOFT_SILVER_PG_2_STATUS_SERVICE: "",
    }),
    false,
  );
  assert.equal(
    gatewayReady("SILVER_PG_2", { ...pg2, PAYTEAM_PG2_MIN_AMOUNT: "" }),
    false,
  );
  assert.equal(
    payinPolicyEnv("SILVER_PG_2", pg2).PAYTEAM_PG5_MIN_AMOUNT,
    "1000",
  );
  assert.equal(gatewayReady("SILVER_PG_5", pg2), true);
});

test("Premium 3 retains its registry identity but is paused for new checkout", () => {
  assert.equal(getPayinGateway("PREMIUM_PG_3").service, "Diamond 4");
  assert.equal(getPayinGateway("PREMIUM_PG_3").endpoint, "premium-pg-3");
  assert.equal(gatewayReady("PREMIUM_PG_3", pg3), false);
  const premium = {
    ...pg3,
    NIXASOFT_PREMIUM_PG3_ENABLED: "true",
    NIXASOFT_PREMIUM_PG3_API_TOKEN: "synthetic-premium-token",
    NIXASOFT_PREMIUM_PG3_REDIRECT_URL: "https://merchant.test/invoice",
    NIXASOFT_PREMIUM_PG3_CHECKOUT_ALLOWED_HOSTS: "cashfree.test",
    NIXASOFT_PREMIUM_PG3_STATUS_SERVICE: "synthetic-premium-service",
    NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "true",
    PAYTEAM_PREMIUM_PG3_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PREMIUM_PG3_PROVIDER_MODE_MAP: '{"CARD":"VISA"}',
    PAYTEAM_PREMIUM_PG3_MIN_AMOUNT: "30",
    PAYTEAM_PREMIUM_PG3_MAX_AMOUNT: "1000",
    PAYTEAM_PREMIUM_PG3_T1_MIN_DELAY_HOURS: "24",
  };
  assert.equal(gatewayReady("PREMIUM_PG_3", premium), false);
  assert.equal(
    gatewayReady("PREMIUM_PG_3", {
      ...premium,
      NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "false",
    }),
    false,
  );
  assert.equal(
    gatewayReady("PREMIUM_PG_3", {
      ...premium,
      PAYTEAM_PREMIUM_PG3_MIN_AMOUNT: "",
    }),
    false,
  );
  assert.equal(
    payinPolicyEnv("PREMIUM_PG_3", premium).PAYTEAM_PG5_MIN_AMOUNT,
    "30",
  );
  assert.equal(gatewayReady("SILVER_PG_3", premium), true);
});

test("Premium remains paused even with independent development initiation configured", () => {
  const premium = {
    ...env,
    APP_ENV: "development",
    NODE_ENV: "development",
    NIXASOFT_PREMIUM_PG3_ENABLED: "true",
    NIXASOFT_PREMIUM_PG3_API_TOKEN: "synthetic-premium-token",
    NIXASOFT_PREMIUM_PG3_REDIRECT_URL:
      "http://localhost:5173/user/payments/invoice",
    NIXASOFT_PREMIUM_PG3_CHECKOUT_ALLOWED_HOSTS: "cashfree.test",
    NIXASOFT_PREMIUM_PG3_STATUS_SERVICE: "",
    NIXASOFT_PREMIUM_PG3_SETTLEMENT_CONFIRMED: "false",
    PAYTEAM_PREMIUM_PG3_CHECKOUT_METHODS_CONFIRMED: "false",
    PAYTEAM_PREMIUM_PG3_UNIFORM_OPERATOR_CODES: "",
    PAYTEAM_PREMIUM_PG3_PROVIDER_MODE_MAP: "{}",
    PAYTEAM_PREMIUM_PG3_MIN_AMOUNT: "100",
    PAYTEAM_PREMIUM_PG3_MAX_AMOUNT: "100000",
    PAYTEAM_PREMIUM_PG3_T1_MIN_DELAY_HOURS: "24",
  };
  assert.equal(gatewayReady("PREMIUM_PG_3", premium), false);
  assert.equal(
    gatewayReady("PREMIUM_PG_3", {
      ...premium,
      APP_ENV: "production",
      NODE_ENV: "production",
    }),
    false,
  );
  assert.equal(
    gatewayReady("PREMIUM_PG_3", {
      ...premium,
      NIXASOFT_PREMIUM_PG3_ENABLED: "false",
    }),
    false,
  );
  assert.equal(
    gatewayReady("PREMIUM_PG_3", {
      ...premium,
      PAYTEAM_PREMIUM_PG3_MIN_AMOUNT: "",
    }),
    false,
  );
});

test("Silver production checkout requires explicit settlement approval and all five methods", () => {
  const production = {
    ...env,
    APP_ENV: "production",
    NODE_ENV: "production",
    PAYTEAM_PG5_PROVIDER_MODE_MAP: JSON.stringify(
      Object.fromEntries(
        ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"].map((code) => [
          code,
          code,
        ]),
      ),
    ),
  };
  assert.equal(gatewayReady("SILVER_PG_5", production), false);
  assert.equal(
    gatewayReady("SILVER_PG_5", {
      ...production,
      NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED: "true",
    }),
    true,
  );
  assert.equal(
    gatewayReady("SILVER_PG_5", {
      ...production,
      NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED: "true",
      PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"UPI":"UPI"}',
    }),
    false,
  );
});

test("PG1 uses isolated credentials and five-method policy; production additionally requires settlement approval", () => {
  const pg1 = {
    ...env,
    NIXASOFT_SILVER_PG_1_ENABLED: "true",
    NIXASOFT_SILVER_PG_1_API_TOKEN: "synthetic-pg1-token",
    NIXASOFT_SILVER_PG_1_CHECKOUT_ALLOWED_HOSTS: "nexaeducation.in",
    NIXASOFT_SILVER_PG_1_STATUS_SERVICE: "synthetic-status-service",
    PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED: "false",
    PAYTEAM_PG1_UNIFORM_OPERATOR_CODES: "UPI,VISA,RUPAY,MASTERCARD,CORPORATE",
    PAYTEAM_PG1_PROVIDER_MODE_MAP: "{}",
    PAYTEAM_PG1_MIN_AMOUNT: "1000",
    PAYTEAM_PG1_MAX_AMOUNT: "5000",
    PAYTEAM_PG1_T1_MIN_DELAY_HOURS: "24",
  };
  assert.equal(getPayinGateway("SILVER_PG_1").service, "Silver 1");
  assert.equal(gatewayReady("SILVER_PG_1", env), false);
  assert.equal(gatewayReady("SILVER_PG_1", pg1), true);
  for (const patch of [
    { NIXASOFT_SILVER_PG_1_API_TOKEN: "" },
    { NIXASOFT_SILVER_PG_1_STATUS_SERVICE: "" },
    { PAYTEAM_PG1_UNIFORM_OPERATOR_CODES: "UPI" },
  ])
    assert.equal(gatewayReady("SILVER_PG_1", { ...pg1, ...patch }), false);
  const prod = { ...pg1, APP_ENV: "production", NODE_ENV: "production" };
  assert.equal(gatewayReady("SILVER_PG_1", prod), false);
  assert.equal(
    gatewayReady("SILVER_PG_1", {
      ...prod,
      NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED: "true",
    }),
    false,
  );
});

test("all Silver production gateways reject uniform pricing even with settlement approval", () => {
  const codes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  for (const number of [1, 2, 3, 5]) {
    const gateway = "SILVER_PG_" + number;
    const prefix = "PAYTEAM_PG" + number + "_";
    const settings = {
      ...env, APP_ENV: "production", NODE_ENV: "production",
      ["NIXASOFT_" + gateway + "_ENABLED"]: "true",
      ["NIXASOFT_" + gateway + "_API_TOKEN"]: "synthetic-token",
      ["NIXASOFT_" + gateway + "_CHECKOUT_ALLOWED_HOSTS"]: "checkout.test",
      ["NIXASOFT_" + gateway + "_STATUS_SERVICE"]: "synthetic-status",
      ["NIXASOFT_" + gateway + "_SETTLEMENT_CONFIRMED"]: "true",
      [prefix + "CHECKOUT_METHODS_CONFIRMED"]: "true",
      [prefix + "PROVIDER_MODE_MAP"]: JSON.stringify(Object.fromEntries(codes.map(code => ["synthetic-" + code, code]))),
      [prefix + "MIN_AMOUNT"]: "100", [prefix + "MAX_AMOUNT"]: "5000",
    };
    assert.equal(gatewayReady(gateway, settings), true, gateway);
    assert.equal(gatewayReady(gateway, { ...settings, [prefix + "CHECKOUT_METHODS_CONFIRMED"]: "false", [prefix + "PROVIDER_MODE_MAP"]: "{}", [prefix + "UNIFORM_OPERATOR_CODES"]: codes.join(",") }), false, gateway);
  }
});

test("application Add Money minimum is 100 INR while higher gateway minima remain intact", () => {
  const settings = {
    PAYTEAM_PG1_MIN_AMOUNT: "10",
    PAYTEAM_PG2_MIN_AMOUNT: "100.00",
    PAYTEAM_PG3_MIN_AMOUNT: "1000",
    PAYTEAM_PG5_MIN_AMOUNT: "99.99",
    PAYTEAM_PREMIUM_PG3_MIN_AMOUNT: "invalid",
  };
  const result = withPayinMinimum(settings);
  assert.equal(result.PAYTEAM_PG1_MIN_AMOUNT, "100.00");
  assert.equal(result.PAYTEAM_PG2_MIN_AMOUNT, "100.00");
  assert.equal(result.PAYTEAM_PG3_MIN_AMOUNT, "1000");
  assert.equal(result.PAYTEAM_PG5_MIN_AMOUNT, "100.00");
  assert.equal(result.PAYTEAM_PREMIUM_PG3_MIN_AMOUNT, "invalid");
  assert.equal(settings.PAYTEAM_PG1_MIN_AMOUNT, "10");
  assert.equal(withPayinMinimum({}).PAYTEAM_PG1_MIN_AMOUNT, undefined);
});


test("production preflight permits disabled checkout and rejects invalid enabled gateways without I/O", () => {
  const prod = { APP_ENV: "production", NODE_ENV: "production" };
  assert.doesNotThrow(() => assertProductionPayinConfiguration(prod));
  assert.doesNotThrow(() => assertProductionPayinConfiguration({ ...prod, PAYTEAM_PAYIN_ROUTES_ENABLED: "true" }));
  assert.doesNotThrow(() => assertProductionPayinConfiguration({ ...prod, NIXASOFT_SILVER_PG_5_ENABLED: "true" }));
  assert.throws(() => assertProductionPayinConfiguration({ ...prod, PAYTEAM_PAYIN_ROUTES_ENABLED: "TRUE" }), /PAYTEAM_PAYIN_ROUTES_ENABLED must be true or false/);
  assert.throws(() => assertProductionPayinConfiguration({ ...prod, PAYTEAM_PAYIN_CALLBACKS_ENABLED: "true" }), /Unsigned pay-in callback/);
  const ready = { ...env, ...prod, NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED: "true",
    PAYTEAM_PG5_PROVIDER_MODE_MAP: JSON.stringify(Object.fromEntries(["UPI","VISA","RUPAY","MASTERCARD","CORPORATE"].map(code => ["synthetic-" + code, code]))) };
  assert.doesNotThrow(() => assertProductionPayinConfiguration(ready));
  for (const patch of [
    { NIXASOFT_SILVER_PG_5_API_TOKEN: "" },
    { NIXASOFT_SILVER_PG_5_BASIC_AUTH: "" },
    { NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "" },
    { NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED: "false" },
    { PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"synthetic-UPI":"UPI"}' },
    { PAYTEAM_PG5_MAX_AMOUNT: "50" },
    { PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "48" },
  ]) {
    assert.throws(() => assertProductionPayinConfiguration({ ...ready, ...patch }), /SILVER_PG_5 is enabled but its production checkout configuration/);
  }
  assert.doesNotThrow(() => assertProductionPayinConfiguration({ ...ready, NIXASOFT_SILVER_PG_5_ENABLED: "false", NIXASOFT_SILVER_PG_5_BASIC_AUTH: "" }));
  assert.throws(() => assertProductionPayinConfiguration({ ...ready, NIXASOFT_SILVER_PG_2_ENABLED: "true" }), /SILVER_PG_2 is enabled/);
  assert.doesNotThrow(() => assertProductionPayinConfiguration({ ...ready, NIXASOFT_PREMIUM_PG3_ENABLED: "true" }));
  assert.doesNotThrow(() => assertProductionPayinConfiguration({ ...ready, APP_ENV: "development", NODE_ENV: "development", PAYTEAM_PAYIN_CALLBACKS_ENABLED: "true" }));
});
