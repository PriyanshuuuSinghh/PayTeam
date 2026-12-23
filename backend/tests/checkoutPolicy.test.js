import assert from "node:assert/strict";
import { test } from "node:test";
import { payinPolicyEnv } from "../src/modules/payments/payin/payinGateways.js";
import {
  HOSTED_POLICY,
  LEGACY_HOSTED_POLICY,
  readCheckoutPolicy,
  validateHostedSelection,
  enforceAmountLimits,
  assertMappedMethods,
  assertUniformPricing,
  isConfirmedPg5Operator,
  storedHostedCalculation,
  resolveVerifiedMethod,
  readGatewayCheckoutPolicy,
} from "../src/modules/payments/payin/checkoutPolicy.js";
const env = {
  PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
  PAYTEAM_PG5_MIN_AMOUNT: "10",
  PAYTEAM_PG5_MAX_AMOUNT: "5000",
  PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24",
  PAYTEAM_PG5_PROVIDER_MODE_MAP:
    '{"actual-upi-mode":"UPI","actual-card-mode":"RUPAY"}',
};
const policy = readCheckoutPolicy(env);
const methods = [
  { operator: { code: "UPI" }, walletCredit: "98.00" },
  { operator: { code: "RUPAY" }, walletCredit: "95.00" },
];
test("production limits and method mappings are mandatory, no customer-specific switch", () => {
  assert.throws(() => readCheckoutPolicy({}), {
    code: "PG5_POLICY_UNAVAILABLE",
  });
  assert.throws(
    () =>
      readCheckoutPolicy({
        ...env,
        PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "false",
      }),
    { code: "PG5_POLICY_UNAVAILABLE" },
  );
  enforceAmountLimits(validateHostedSelection("1001.00", "INSTANT"), policy);
  assert.throws(() => enforceAmountLimits(500001n, policy), {
    code: "PG5_AMOUNT_LIMIT",
  });
  assert.throws(() => validateHostedSelection("1000.00", "T_PLUS_1"), {
    code: "PG5_NON_ROUND_AMOUNT_REQUIRED",
  });
  assert.throws(() => validateHostedSelection("1001.00", "unknown"), {
    code: "SETTLEMENT_TYPE_REQUIRED",
  });
});
test("every enabled checkout method must have a published price and actual mode is matched exactly", () => {
  assertMappedMethods(methods, policy);
  assert.throws(() => assertMappedMethods(methods.slice(0, 1), policy), {
    code: "PG5_METHOD_PRICING_INCOMPLETE",
  });
  const snapshot = {
    policy: HOSTED_POLICY,
    methods,
    modeMappings: policy.modeMappings,
  };
  assert.equal(resolveVerifiedMethod(snapshot, "actual-card-mode"), methods[1]);
  assert.equal(resolveVerifiedMethod(snapshot, "unknown"), null);
  assert.equal(resolveVerifiedMethod(snapshot, "ACTUAL-CARD-MODE"), null);
});
test("historical initiation-only orders are recognized but never matched to new settlement policy", () => {
  const old = {
    policy: LEGACY_HOSTED_POLICY,
    settlementType: "INSTANT",
    methods,
  };
  assert.deepEqual(
    storedHostedCalculation({ calculation_snapshot: JSON.stringify(old) }),
    old,
  );
  assert.equal(resolveVerifiedMethod(old, "actual-upi-mode"), null);
});

test("Admin may approve only a provider-confirmed catalogue operator", () => {
  assert.equal(isConfirmedPg5Operator("UPI", env), true);
  assert.equal(isConfirmedPg5Operator("PG5_CHECKOUT", env), false);
  assert.equal(isConfirmedPg5Operator("UNKNOWN", env), false);
  assert.equal(isConfirmedPg5Operator("UPI", {}), false);
});

test("real gateway readiness requires verified method policy and provider credentials, not a callback or customer test ID", async () => {
  const { paymentGatewayOperationallyAvailable } =
    await import("../src/modules/scheme-management/paymentGatewayAvailability.js");
  const gateway = {
    code: "SILVER_PG_5",
    endpoint: "nixa-silver-5",
    enabled: 1,
    callbackAuthConfirmed: 0,
  };
  const runtime = {
    ...env,
    PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "true",
    NIXASOFT_SILVER_PG_5_ENABLED: "true",
    NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-unit-token",
    NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
    NIXASOFT_ADD_MONEY_REDIRECT_URL:
      "https://merchant.test/user/payments/invoice",
    NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "Silver-5",
  };
  assert.equal(paymentGatewayOperationallyAvailable(gateway, runtime), true);
  assert.equal(
    paymentGatewayOperationallyAvailable({ ...gateway, enabled: 0 }, runtime),
    false,
  );
  assert.equal(
    paymentGatewayOperationallyAvailable(gateway, {
      ...runtime,
      PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "false",
    }),
    false,
  );
  assert.equal(
    paymentGatewayOperationallyAvailable(gateway, {
      ...runtime,
      NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "",
    }),
    false,
  );
});

const uniformEnv = {
  ...env,
  PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "false",
  PAYTEAM_PG5_PROVIDER_MODE_MAP: "{}",
  PAYTEAM_PG5_UNIFORM_OPERATOR_CODES: "CREDIT_CARD,DEBIT_CARD",
};
const uniformPolicy = readCheckoutPolicy(uniformEnv);
const uniformMethods = ["CREDIT_CARD", "DEBIT_CARD"].map((code) => ({
  operator: { code },
  serviceCharge: "2.00",
  instantCharge: "1.00",
  totalCharges: "3.00",
  walletCredit: "97.00",
  coinsEarned: "50.500000",
}));
test("explicit uniform policy enables only listed catalogue operators without fabricated mode codes", () => {
  assert.deepEqual(uniformPolicy.modeMappings, []);
  assert.deepEqual(uniformPolicy.uniformOperatorCodes, [
    "CREDIT_CARD",
    "DEBIT_CARD",
  ]);
  assert.equal(isConfirmedPg5Operator("CREDIT_CARD", uniformEnv), true);
  assert.equal(isConfirmedPg5Operator("UPI", uniformEnv), false);
  assert.throws(
    () =>
      readCheckoutPolicy({
        ...uniformEnv,
        PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
      }),
    { code: "PG5_POLICY_UNAVAILABLE" },
  );
  assert.throws(
    () =>
      readCheckoutPolicy({
        ...uniformEnv,
        PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"CARD":"CREDIT_CARD"}',
      }),
    { code: "PG5_POLICY_UNAVAILABLE" },
  );
  assert.throws(
    () =>
      readCheckoutPolicy({
        ...uniformEnv,
        PAYTEAM_PG5_UNIFORM_OPERATOR_CODES: "PG5_CHECKOUT",
      }),
    { code: "PG5_POLICY_UNAVAILABLE" },
  );
});
test("uniform quote must cover all configured operators with identical economic results; actual mode is not invented", () => {
  assertMappedMethods(uniformMethods, uniformPolicy);
  assertUniformPricing(uniformMethods, uniformPolicy);
  const snapshot = {
    policy: HOSTED_POLICY,
    ...uniformPolicy,
    methods: uniformMethods,
  };
  assert.equal(
    resolveVerifiedMethod(snapshot, "provider-card-code").operator.name,
    "All checkout methods",
  );
  assert.equal(resolveVerifiedMethod(snapshot, null).walletCredit, "97.00");
  assert.throws(
    () => assertMappedMethods(uniformMethods.slice(0, 1), uniformPolicy),
    { code: "PG5_METHOD_PRICING_INCOMPLETE" },
  );
  for (const field of [
    "serviceCharge",
    "instantCharge",
    "totalCharges",
    "walletCredit",
    "coinsEarned",
  ]) {
    const bad = [
      uniformMethods[0],
      {
        ...uniformMethods[1],
        [field]: field === "coinsEarned" ? "1.000000" : "9.99",
      },
    ];
    assert.throws(() => assertUniformPricing(bad, uniformPolicy), {
      code: "PG5_UNIFORM_PRICING_MISMATCH",
    });
    assert.equal(
      resolveVerifiedMethod({ ...snapshot, methods: bad }, "unknown"),
      null,
    );
  }
});

test("Silver 1 status-based pricing needs no invented callback secret; unapproved checkout is development only", () => {
  const env = {
    APP_ENV: "development",
    PAYTEAM_PG1_CALLBACK_PRICING: "true",
    PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED: "false",
    PAYTEAM_PG1_CORPORATE_SUBTYPES: "",
    NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED: "false",
  };
  const policyEnv = {
    PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "false",
    PAYTEAM_PG5_PROVIDER_MODE_MAP: "{}",
    PAYTEAM_PG5_MIN_AMOUNT: "100",
    PAYTEAM_PG5_MAX_AMOUNT: "5000",
    PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24",
  };
  const policy = readGatewayCheckoutPolicy("SILVER_PG_1", env, policyEnv);
  assert.equal(policy.callbackOperatorPricing, true);
  assert.equal(policy.verificationPending, true);
  assert.equal(policy.modeMappings.length, 5);
  assert.throws(
    () =>
      readGatewayCheckoutPolicy(
        "SILVER_PG_1",
        { ...env, APP_ENV: "production" },
        policyEnv,
      ),
    { code: "PG5_POLICY_UNAVAILABLE" },
  );
  assert.throws(
    () => readGatewayCheckoutPolicy("SILVER_PG_2", env, policyEnv),
    { code: "PG5_POLICY_UNAVAILABLE" },
  );
  const approved = {
    ...env,
    APP_ENV: "production",
    PAYTEAM_PG1_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED: "true",
    NIXASOFT_SILVER_PG_1_SETTLEMENT_CONFIRMED: "true",
    PAYTEAM_PG1_CORPORATE_SUBTYPES: "business,commercial",
  };
  assert.equal(
    readGatewayCheckoutPolicy("SILVER_PG_1", approved, policyEnv)
      .verificationPending,
    false,
  );
});


test("synthetic status policies require independent gateway approvals without a provider map", () => {
  for (const number of [1, 2, 5]) {
    const gateway = "SILVER_PG_" + number;
    const prefix = "PAYTEAM_PG" + number + "_";
    const approvals = [
      "NIXASOFT_" + gateway + "_SETTLEMENT_CONFIRMED",
      prefix + "CHECKOUT_METHODS_CONFIRMED",
      ...(number === 1 ? ["PAYTEAM_PG1_CALLBACK_PRICING", "PAYTEAM_PG1_CALLBACK_METHODS_CONFIRMED"]
        : [prefix + "STATUS_METHODS_CONFIRMED"]),
    ];
    const settings = {
      APP_ENV: "production",
      [prefix + "MIN_AMOUNT"]: "100",
      [prefix + "MAX_AMOUNT"]: "5000",
      ...(number === 1 ? { PAYTEAM_PG1_CORPORATE_SUBTYPES: "business,commercial" } : {}),
      ...Object.fromEntries(approvals.map(key => [key, "true"])),
    };
    const read = (env) => readGatewayCheckoutPolicy(gateway, env, payinPolicyEnv(gateway, env));
    const policy = read(settings);
    assert.equal(policy.callbackOperatorPricing, true);
    assert.equal(policy.verificationPending, false);
    assert.equal(policy.modeMappings.length, 5);
    for (const key of approvals)
      assert.throws(() => read({ ...settings, [key]: "false" }), { code: "PG5_POLICY_UNAVAILABLE" });
    if (number !== 1) {
      const retained = { ...settings, [prefix + "PROVIDER_MODE_MAP"]: '{"legacy":"VISA"}' };
      assert.deepEqual(read(retained), policy);
      assert.equal(readCheckoutPolicy(payinPolicyEnv(gateway, retained)).modeMappings[0].mode, "legacy");
    }
  }
});

test("T+1 uses the fixed 24-hour policy without a gateway-specific environment variable", () => {
  const { PAYTEAM_PG5_T1_MIN_DELAY_HOURS, ...settings } = env;
  assert.equal(readCheckoutPolicy(settings).t1MinimumDelayHours, 24);
  for (const invalid of ["", "1", "48", "NaN"]) {
    assert.throws(() => readCheckoutPolicy({ ...settings, PAYTEAM_PG5_T1_MIN_DELAY_HOURS: invalid }), { code: "PG5_POLICY_UNAVAILABLE" });
  }
});

test("historical uniform snapshots remain resolvable but cannot be quoted for new production orders", () => {
  const codes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  const settings = { ...uniformEnv, PAYTEAM_PG5_UNIFORM_OPERATOR_CODES: codes.join(",") };
  const runtime = { APP_ENV: "production", NIXASOFT_SILVER_PG_5_SETTLEMENT_CONFIRMED: "true" };
  assert.throws(() => readGatewayCheckoutPolicy("SILVER_PG_5", runtime, settings), { code: "PG5_POLICY_UNAVAILABLE" });
  const historical = { ...uniformPolicy, policy: HOSTED_POLICY, methods: uniformMethods };
  assert.equal(resolveVerifiedMethod(historical, null).walletCredit, "97.00");
});
