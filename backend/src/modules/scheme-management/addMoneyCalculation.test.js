import assert from "node:assert/strict";
import { test } from "node:test";
import ApiError from "../../utils/ApiError.js";
import { calculateAddMoney } from "./addMoneyCalculation.js";
import { createAddMoneyCalculationService } from "./addMoneyCalculation.service.js";
import { createAddMoneyConfigurationRepository } from "./addMoneyConfiguration.repository.js";
import { parseAddMoneyConfiguration } from "./addMoneyConfiguration.validator.js";

const now = new Date("2026-11-28T12:00:00.000Z");
const configuration = (overrides = {}) => ({
  id: "19",
  configurationId: "19",
  revision: 2,
  schemeId: "5",
  schemeCode: "STANDARD",
  schemeName: "Standard",
  schemeVersionId: "32",
  schemeVersionNumber: 4,
  status: "published",
  serviceCode: "ADD_MONEY",
  serviceName: "Add Money",
  serviceEnabled: true,
  enabled: true,
  effectiveFrom: "2026-11-01T00:00:00.000Z",
  effectiveTo: null,
  currency: "INR",
  roundingMode: "HALF_UP",
  gatewaySelection: "PRIORITY",
  gateways: [
    {
      code: "PREMIUM_PG_3",
      classification: "PREMIUM",
      eligible: true,
      priority: 1,
      operationallyAvailable: false,
    },
  ],
  rules: [],
  ...overrides,
});

function validBody(overrides = {}) {
  return {
    enabled: true,
    effectiveFrom: "2026-11-01T00:00:00.000Z",
    effectiveTo: null,
    currency: "INR",
    roundingMode: "HALF_UP",
    gatewaySelection: "PRIORITY",
    gateways: [{ code: "PREMIUM_PG_3", eligible: true, priority: 1 }],
    rules: [],
    ...overrides,
  };
}

test("calculation resolves explicit assigned or default scheme and snapshots its published version", async () => {
  let calls = 0;
  let assigned = true;
  const database = {
    async getConnection() {
      return {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, params = []) {
          if (sql.includes("SELECT status FROM users"))
            return [[{ status: "active" }], []];
          if (sql.includes("LEFT JOIN scheme_default"))
            return [
              [
                {
                  userId: "52",
                  assignedSchemeId: assigned ? "5" : null,
                  assignedCode: assigned ? "STANDARD" : null,
                  assignedName: assigned ? "Standard" : null,
                  assignedStatus: assigned ? 1 : null,
                  defaultId: "5",
                  defaultCode: "STANDARD",
                  defaultName: "Standard",
                },
              ],
              [],
            ];
          if (sql.includes("FROM schemes s")) {
            calls++;
            assert.equal(params[1], "5");
            return [
              [
                {
                  schemeId: "5",
                  schemeCode: "STANDARD",
                  schemeName: "Standard",
                  schemeVersionId: "32",
                  schemeVersionNumber: 4,
                  status: "published",
                  serviceCode: "ADD_MONEY",
                  serviceName: "Add Money",
                  catalogueStatus: 1,
                  configurationId: "19",
                  revision: 2,
                  enabled: 1,
                  effectiveFrom: new Date("2026-11-01T00:00:00Z"),
                  effectiveTo: null,
                  currency: "INR",
                  roundingMode: "HALF_UP",
                  gatewaySelection: "PRIORITY",
                },
              ],
              [],
            ];
          }
          if (sql.includes("FROM scheme_add_money_configurations WHERE"))
            return [
              [
                {
                  id: "19",
                  schemeVersionId: "32",
                  serviceCode: "ADD_MONEY",
                  revision: 2,
                  enabled: 1,
                  effectiveFrom: new Date("2026-11-01T00:00:00Z"),
                  effectiveTo: null,
                  currency: "INR",
                  roundingMode: "HALF_UP",
                  gatewaySelection: "PRIORITY",
                },
              ],
              [],
            ];
          if (sql.includes("FROM scheme_add_money_rules")) return [[], []];
          if (sql.includes("FROM scheme_gateway_eligibility"))
            return [
              [
                {
                  code: "PREMIUM_PG_3",
                  eligible: 1,
                  priority: 1,
                  classification: "PREMIUM",
                  providerEnabled: 0,
                  callbackAuthConfirmed: 0,
                  endpoint: "premium-pg-3",
                },
              ],
              [],
            ];
          assert.fail(`Unexpected query: ${sql}`);
        },
      };
    },
  };
  const repository = createAddMoneyConfigurationRepository(database);
  const service = createAddMoneyCalculationService({
    repository,
    now: () => now,
  });
  const first = await service.calculate({
    customerId: "52",
    serviceCode: "ADD_MONEY",
    requestedAmount: "10.00",
  });
  assert.equal(first.schemeVersion.id, "32");
  assert.equal(first.schemeVersion.configurationReference, "19");
  assert.equal(first.schemeAssignmentSource, "assigned");
  assert.equal(first.selectedGateway.code, "PREMIUM_PG_3");
  assert.equal(first.selectedGateway.operationallyAvailable, false);
  assert.equal(calls, 1);
  assigned = false;
  const second = await service.calculate({
    customerId: "52",
    serviceCode: "ADD_MONEY",
    requestedAmount: "10.00",
  });
  assert.equal(second.scheme.id, "5");
  assert.equal(second.schemeAssignmentSource, "default");
  assert.equal(calls, 2);
});

test("fixed charges, percentage tax, wallet deduction, cashback and points use exact paise arithmetic", () => {
  const result = calculateAddMoney({
    configuration: configuration({
      rules: [
        {
          code: "SERVICE_FEE",
          name: "Service fee",
          sequence: 1,
          kind: "CHARGE",
          chargeCategory: "OTHER",
          calculationType: "FIXED",
          value: "1.25",
          calculationBase: "REQUESTED_AMOUNT",
          effect: "PAYABLE_ADD",
        },
        {
          code: "FEE_TAX",
          name: "Tax on service fee",
          sequence: 2,
          kind: "TAX",
          calculationType: "PERCENTAGE",
          value: "18.0000",
          calculationBase: "RULE_AMOUNT",
          baseRuleCode: "SERVICE_FEE",
          effect: "PAYABLE_ADD",
        },
        {
          code: "LOAD_FEE",
          name: "Wallet load fee",
          sequence: 3,
          kind: "CHARGE",
          chargeCategory: "INSTANT_WALLET_LOAD",
          calculationType: "PERCENTAGE",
          value: "0.5000",
          calculationBase: "REQUESTED_AMOUNT",
          effect: "WALLET_CREDIT_DEDUCT",
        },
        {
          code: "WELCOME_CASHBACK",
          name: "Cashback",
          sequence: 4,
          kind: "CASHBACK",
          calculationType: "PERCENTAGE",
          value: "2.0000",
          calculationBase: "REQUESTED_AMOUNT",
          effect: "CASHBACK_CREDIT",
        },
        {
          code: "REWARD",
          name: "Reward points",
          sequence: 5,
          kind: "REWARD_POINTS",
          calculationType: "POINTS_PER_RUPEE",
          value: "1.5000",
          calculationBase: "REQUESTED_AMOUNT",
          effect: "POINTS_CREDIT",
        },
      ],
    }),
    requestedAmount: "100.00",
    calculatedAt: now,
  });
  assert.equal(result.totalCustomerPayable, "100.00");
  assert.equal(result.netMainWalletCredit, "98.02");
  assert.ok(
    [...result.charges, ...result.taxes].every(
      (rule) => rule.effect === "WALLET_CREDIT_DEDUCT",
    ),
  );
  assert.equal(result.cashback.amount, "2.00");
  assert.equal(result.totalMainWalletCredit, "100.02");
  assert.equal(result.rewardPoints, "150");
  assert.equal(result.taxes[0].amount, "0.23");
  assert.equal(result.charges[1].amount, "0.50");
  assert.equal(result.charges[1].chargeCategory, "INSTANT_WALLET_LOAD");
});

test("gateway-scoped charges apply only to the selected eligible PG", () => {
  const config = configuration({
    gatewaySelection: "EXPLICIT",
    gateways: [
      {
        code: "SILVER_PG_1",
        classification: "SILVER",
        eligible: true,
        priority: 1,
        operationallyAvailable: false,
      },
      {
        code: "PREMIUM_PG_3",
        classification: "PREMIUM",
        eligible: true,
        priority: 2,
        operationallyAvailable: false,
      },
    ],
    rules: [
      {
        code: "BASE_FEE",
        name: "Base fee",
        gatewayCode: null,
        sequence: 1,
        kind: "CHARGE",
        chargeCategory: "OTHER",
        calculationType: "FIXED",
        value: "1.00",
        calculationBase: "REQUESTED_AMOUNT",
        effect: "PAYABLE_ADD",
      },
      {
        code: "SILVER_FEE",
        name: "Silver fee",
        gatewayCode: "SILVER_PG_1",
        sequence: 2,
        kind: "CHARGE",
        chargeCategory: "OTHER",
        calculationType: "FIXED",
        value: "2.00",
        calculationBase: "REQUESTED_AMOUNT",
        effect: "PAYABLE_ADD",
      },
      {
        code: "PREMIUM_FEE",
        name: "Premium fee",
        gatewayCode: "PREMIUM_PG_3",
        sequence: 2,
        kind: "CHARGE",
        chargeCategory: "OTHER",
        calculationType: "FIXED",
        value: "3.00",
        calculationBase: "REQUESTED_AMOUNT",
        effect: "PAYABLE_ADD",
      },
    ],
  });
  const silver = calculateAddMoney({
    configuration: config,
    requestedAmount: "10.00",
    context: { gatewayCode: "SILVER_PG_1" },
    calculatedAt: now,
  });
  const premium = calculateAddMoney({
    configuration: config,
    requestedAmount: "10.00",
    context: { gatewayCode: "PREMIUM_PG_3" },
    calculatedAt: now,
  });
  assert.equal(silver.totalCustomerPayable, "10.00");
  assert.equal(premium.totalCustomerPayable, "10.00");
  assert.equal(silver.netMainWalletCredit, "7.00");
  assert.equal(premium.netMainWalletCredit, "6.00");
  assert.deepEqual(
    silver.charges.map(({ code }) => code),
    ["BASE_FEE", "SILVER_FEE"],
  );
  assert.deepEqual(
    premium.charges.map(({ code }) => code),
    ["BASE_FEE", "PREMIUM_FEE"],
  );
});

test("rounding is explicit: HALF_UP rounds a half paise up and DOWN truncates", () => {
  const make = (roundingMode) =>
    calculateAddMoney({
      configuration: configuration({
        roundingMode,
        rules: [
          {
            code: "HALF",
            name: "Half paise",
            sequence: 1,
            kind: "TAX",
            calculationType: "PERCENTAGE",
            value: "50.0000",
            calculationBase: "REQUESTED_AMOUNT",
            effect: "PAYABLE_ADD",
          },
        ],
      }),
      requestedAmount: "0.03",
      calculatedAt: now,
    });
  assert.equal(make("HALF_UP").netMainWalletCredit, "0.01");
  assert.equal(make("DOWN").netMainWalletCredit, "0.02");
});

test("priority selection is deterministic, explicit selection is required, and ineligible gateways are rejected", () => {
  const multi = configuration({
    gateways: [
      {
        code: "SILVER_PG_1",
        classification: "SILVER",
        eligible: true,
        priority: 2,
      },
      {
        code: "PREMIUM_PG_3",
        classification: "PREMIUM",
        eligible: true,
        priority: 1,
      },
    ],
  });
  assert.equal(
    calculateAddMoney({
      configuration: multi,
      requestedAmount: "1.00",
      calculatedAt: now,
    }).selectedGateway.code,
    "PREMIUM_PG_3",
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration({
          gateways: [
            { code: "SILVER_PG_1", eligible: true, priority: 1 },
            { code: "PREMIUM_PG_3", eligible: true, priority: 1 },
          ],
        }),
        requestedAmount: "1.00",
        calculatedAt: now,
      }),
    { code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration({ gatewaySelection: "EXPLICIT" }),
        requestedAmount: "1.00",
        calculatedAt: now,
      }),
    { code: "GATEWAY_SELECTION_REQUIRED" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: multi,
        requestedAmount: "1.00",
        context: { gatewayCode: "SILVER_PG_1" },
        calculatedAt: now,
      }),
    { code: "GATEWAY_PRIORITY_MISMATCH" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: multi,
        requestedAmount: "1.00",
        context: { gatewayCode: "SILVER_PG_2" },
        calculatedAt: now,
      }),
    { code: "GATEWAY_NOT_ELIGIBLE" },
  );
});

test("disabled service/configuration, expired versions, invalid amounts and bad rules fail closed", () => {
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration({ serviceEnabled: false }),
        requestedAmount: "1.00",
        calculatedAt: now,
      }),
    { code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration({ enabled: false }),
        requestedAmount: "1.00",
        calculatedAt: now,
      }),
    { code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration({ status: "retired" }),
        requestedAmount: "1.00",
        calculatedAt: now,
      }),
    { code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration({
          effectiveTo: "2026-11-28T12:00:00.000Z",
        }),
        requestedAmount: "1.00",
        calculatedAt: now,
      }),
    { code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration(),
        requestedAmount: "01.00",
        calculatedAt: now,
      }),
    { code: "AMOUNT_INVALID" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration(),
        requestedAmount: "0.001",
        calculatedAt: now,
      }),
    { code: "AMOUNT_INVALID" },
  );
  assert.throws(
    () =>
      calculateAddMoney({
        configuration: configuration({
          rules: [
            {
              code: "BAD",
              sequence: 1,
              kind: "CHARGE",
              calculationType: "FIXED",
              value: "0.0010",
              calculationBase: "REQUESTED_AMOUNT",
              effect: "PAYABLE_ADD",
            },
          ],
        }),
        requestedAmount: "1.00",
        calculatedAt: now,
      }),
    { code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE" },
  );
});

test("missing or unavailable pricing is never replaced with default rates", async () => {
  const service = createAddMoneyCalculationService({
    repository: {
      async resolveApplicableConfiguration() {
        throw new ApiError(
          503,
          "no pricing",
          [],
          "ADD_MONEY_CONFIGURATION_UNAVAILABLE",
        );
      },
    },
    now: () => now,
  });
  await assert.rejects(
    service.calculate({
      customerId: "52",
      serviceCode: "ADD_MONEY",
      requestedAmount: "10.00",
    }),
    {
      statusCode: 503,
      code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE",
    },
  );
  await assert.rejects(
    createAddMoneyCalculationService({
      repository: {
        async resolveApplicableConfiguration() {
          return null;
        },
      },
      now: () => now,
    }).calculate({
      customerId: "52",
      serviceCode: "ADD_MONEY",
      requestedAmount: "10.00",
    }),
    { code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE" },
  );
});

test("a later scheme-version change does not mutate a previously returned calculation snapshot", async () => {
  let current = configuration({
    rules: [
      {
        code: "FEE",
        name: "Fee",
        sequence: 1,
        kind: "CHARGE",
        calculationType: "FIXED",
        value: "1.00",
        calculationBase: "REQUESTED_AMOUNT",
        effect: "PAYABLE_ADD",
      },
    ],
  });
  const service = createAddMoneyCalculationService({
    repository: {
      async resolveApplicableConfiguration() {
        return current;
      },
    },
    now: () => now,
  });
  const previous = await service.calculate({
    customerId: "52",
    serviceCode: "ADD_MONEY",
    requestedAmount: "10.00",
  });
  current = configuration({
    configurationId: "20",
    schemeVersionId: "33",
    schemeVersionNumber: 5,
    rules: [
      {
        code: "FEE",
        name: "Fee",
        sequence: 1,
        kind: "CHARGE",
        calculationType: "FIXED",
        value: "2.00",
        calculationBase: "REQUESTED_AMOUNT",
        effect: "PAYABLE_ADD",
      },
    ],
  });
  const next = await service.calculate({
    customerId: "52",
    serviceCode: "ADD_MONEY",
    requestedAmount: "10.00",
  });
  assert.equal(previous.schemeVersion.id, "32");
  assert.equal(previous.totalCustomerPayable, "10.00");
  assert.equal(previous.netMainWalletCredit, "9.00");
  assert.equal(next.schemeVersion.id, "33");
  assert.equal(next.totalCustomerPayable, "10.00");
  assert.equal(next.netMainWalletCredit, "8.00");
});

test("assigned schemes deduct their own rates and reject fees that consume the payment", () => {
  const rule = {
    code: "FEE",
    name: "Fee",
    sequence: 1,
    kind: "CHARGE",
    chargeCategory: "OTHER",
    calculationType: "PERCENTAGE",
    calculationBase: "REQUESTED_AMOUNT",
    effect: "WALLET_CREDIT_DEDUCT",
  };
  for (const [schemeId, rate, net] of [
    ["5", "1.5000", "985.00"],
    ["6", "2.0000", "980.00"],
  ]) {
    const result = calculateAddMoney({
      configuration: configuration({
        schemeId,
        rules: [{ ...rule, value: rate }],
      }),
      requestedAmount: "1000.00",
      calculatedAt: now,
    });
    assert.equal(result.scheme.id, schemeId);
    assert.equal(result.totalCustomerPayable, "1000.00");
    assert.equal(result.netMainWalletCredit, net);
  }
  for (const rate of ["100.0000", "101.0000"]) {
    assert.throws(
      () =>
        calculateAddMoney({
          configuration: configuration({ rules: [{ ...rule, value: rate }] }),
          requestedAmount: "1000.00",
          calculatedAt: now,
        }),
      { code: "ADD_MONEY_CONFIGURATION_UNAVAILABLE" },
    );
  }
});

test("new draft saves normalize legacy add-on charges to wallet deductions", () => {
  const result = parseAddMoneyConfiguration(
    validBody({
      rules: [
        {
          code: "FEE",
          name: "Fee",
          kind: "CHARGE",
          chargeCategory: "OTHER",
          calculationType: "FIXED",
          value: "1.00",
          calculationBase: "REQUESTED_AMOUNT",
          baseRuleCode: null,
          effect: "PAYABLE_ADD",
        },
      ],
    }),
  );
  assert.equal(result.rules[0].effect, "WALLET_CREDIT_DEDUCT");
});

test("admin configuration validation rejects invented effects, bad priorities and ambiguous date windows", () => {
  assert.deepEqual(parseAddMoneyConfiguration(validBody()).enabled, true);
  assert.throws(
    () =>
      parseAddMoneyConfiguration(
        validBody({
          gateways: [
            { code: "SILVER_PG_1", eligible: true, priority: 1 },
            { code: "PREMIUM_PG_3", eligible: true, priority: 1 },
          ],
        }),
      ),
    { code: "ADD_MONEY_CONFIGURATION_INVALID" },
  );
  assert.throws(
    () =>
      parseAddMoneyConfiguration(
        validBody({ effectiveTo: "2026-10-01T00:00:00.000Z" }),
      ),
    { code: "ADD_MONEY_CONFIGURATION_INVALID" },
  );
  assert.throws(
    () =>
      parseAddMoneyConfiguration(
        validBody({ effectiveFrom: "2026-02-30T00:00:00.000Z" }),
      ),
    { code: "ADD_MONEY_CONFIGURATION_INVALID" },
  );
  assert.throws(
    () =>
      parseAddMoneyConfiguration(
        validBody({
          rules: [
            {
              code: "FEE",
              name: "Fee",
              kind: "CHARGE",
              chargeCategory: "OTHER",
              calculationType: "FIXED",
              value: "1.00",
              calculationBase: "REQUESTED_AMOUNT",
              baseRuleCode: null,
              effect: "CASHBACK_CREDIT",
            },
          ],
        }),
      ),
    { code: "ADD_MONEY_CONFIGURATION_INVALID" },
  );
  assert.throws(
    () =>
      parseAddMoneyConfiguration(
        validBody({
          rules: [
            {
              code: "FEE",
              name: "Fee",
              kind: "CHARGE",
              chargeCategory: "OTHER",
              calculationType: "FIXED",
              value: "1.00",
              calculationBase: "REQUESTED_AMOUNT",
              baseRuleCode: null,
              effect: "PAYABLE_ADD",
              gatewayCode: "PREMIUM_PG_2",
            },
          ],
        }),
      ),
    { code: "ADD_MONEY_CONFIGURATION_INVALID" },
  );
  assert.throws(
    () =>
      parseAddMoneyConfiguration(
        validBody({
          gateways: [
            { code: "SILVER_PG_1", eligible: true, priority: 1 },
            { code: "PREMIUM_PG_3", eligible: true, priority: 2 },
          ],
          rules: [
            {
              code: "SILVER_FEE",
              name: "Silver fee",
              gatewayCode: "SILVER_PG_1",
              kind: "CHARGE",
              chargeCategory: "OTHER",
              calculationType: "FIXED",
              value: "1.00",
              calculationBase: "REQUESTED_AMOUNT",
              baseRuleCode: null,
              effect: "PAYABLE_ADD",
            },
            {
              code: "PREMIUM_TAX",
              name: "Premium tax",
              gatewayCode: "PREMIUM_PG_3",
              kind: "TAX",
              calculationType: "PERCENTAGE",
              value: "1.0000",
              calculationBase: "RULE_AMOUNT",
              baseRuleCode: "SILVER_FEE",
              effect: "PAYABLE_ADD",
            },
          ],
        }),
      ),
    { code: "ADD_MONEY_CONFIGURATION_INVALID" },
  );
  assert.throws(
    () => parseAddMoneyConfiguration(validBody({ roundingMode: "FLOAT" })),
    { code: "ADD_MONEY_CONFIGURATION_INVALID" },
  );
});
