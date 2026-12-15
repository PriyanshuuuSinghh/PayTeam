import assert from "node:assert/strict";
import { test } from "node:test";
import "../auth/setupEnv.js";
import { createSilverPg5Repository } from "./shared/payin.repository.js";
import {
  createPayinService,
  applicableStandardRates,
} from "./payin.service.js";
import { gatewayCodes, getPayinGateway } from "./payinGateways.js";

const env = {
  NIXASOFT_PREMIUM_PG3_ENABLED: "false",
  PAYTEAM_PREMIUM_PG3_MIN_AMOUNT: "100",
  PAYTEAM_PREMIUM_PG3_MAX_AMOUNT: "100000",
  PAYTEAM_PREMIUM_PG3_T1_MIN_DELAY_HOURS: "24",
};
function fixture({ configured = 1, databaseEnabled = 0 } = {}) {
  const operators = ["VISA", "UPI"];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, args) {
      if (sql.includes("FROM users u JOIN roles")) return [[{ schemeId: "5" }]];
      if (sql.includes("JOIN payment_gateway_configs g")) {
        assert.equal(args[0], "Diamond 4");
        assert.equal(args[1], "PREMIUM_PG_3");
        assert.equal(args[3], "5");
        assert.match(sql, /g\.enabled = 0/);
        return [
          databaseEnabled === 0
            ? operators.map((code, i) => ({
                serviceId: "6",
                operatorId: String(i + 1),
                operatorCode: code,
                operatorName: code,
              }))
            : [],
        ];
      }
      if (sql.includes("FROM scheme_versions AS version")) {
        const code = operators[Number(args[1]) - 1];
        return [
          [
            {
              versionId: "7",
              versionNumber: 2,
              serviceCode: "Diamond 4",
              operatorCode: code,
              approved: 1,
              configured,
              charge: {
                type: "percentage",
                value: code === "VISA" ? "1.5000" : "2.0000",
              },
              cashback: { type: "disabled" },
              instantCharge: { type: "percentage", value: "0.5000" },
              coinsMultiplier: "1.0000",
            },
          ],
        ];
      }
      assert.fail("Unexpected database query");
    },
  };
  return {
    async getConnection() {
      return connection;
    },
  };
}
test("prepared Premium 3 exposes distinct published rates but cannot create a payable calculation", async () => {
  const repository = createSilverPg5Repository(fixture(), {
    env,
    gatewayCode: "PREMIUM_PG_3",
  });
  const offers = await repository.listOffers("1", { preparationOnly: true });
  assert.equal(offers.length, 2);
  assert.equal(offers[0].minimum, "100.00");
  assert.deepEqual(
    offers[0].methods.map((x) => x.charge.value),
    ["1.5000", "2.0000"],
  );
  assert.deepEqual(await repository.listOffers("1"), []);
  await assert.rejects(
    repository.calculate({
      customerId: "1",
      serviceCode: "ADD_MONEY",
      requestedAmount: "101.00",
      context: { gatewayCode: "PREMIUM_PG_3", settlementType: "INSTANT" },
    }),
    { code: "PG5_POLICY_UNAVAILABLE" },
  );
});
test("prepared rates are hidden if scheme is unpublished or gateway is not explicitly disabled", async () => {
  for (const db of [
    fixture({ configured: 0 }),
    fixture({ databaseEnabled: 1 }),
  ]) {
    const repository = createSilverPg5Repository(db, {
      env,
      gatewayCode: "PREMIUM_PG_3",
    });
    assert.deepEqual(
      await repository.listOffers("1", { preparationOnly: true }),
      [],
    );
  }
  const repository = createSilverPg5Repository(fixture(), {
    env: { ...env, NIXASOFT_PREMIUM_PG3_ENABLED: "true" },
    gatewayCode: "PREMIUM_PG_3",
  });
  assert.deepEqual(
    await repository.listOffers("1", { preparationOnly: true }),
    [],
  );
});
test("paused Premium gateway is absent from customer offers and cannot preview a payment", async () => {
  const contexts = new Map(
    gatewayCodes.map((code) => [
      code,
      {
        gateway: getPayinGateway(code),
        repository: {
          async customerFor() {},
          async listOffers(_id, options) {
            assert.equal(code, "PREMIUM_PG_3");
            assert.equal(options.preparationOnly, true);
            return [{ settlementType: "INSTANT" }];
          },
        },
        service: {
          preview() {
            assert.fail("Unavailable gateway must not preview");
          },
        },
      },
    ]),
  );
  const service = createPayinService({}, { env, contexts });
  const offers = await service.listGateways({ userId: "1" });
  assert.deepEqual(offers, []);
  await assert.rejects(service.preview({ gatewayCode: "PREMIUM_PG_3" }), {
    statusCode: 503,
  });
});

test("five standard rates are disclosed only when every rule applies to actual checkout", () => {
  const codes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  const standard = [
    {
      settlementType: "INSTANT",
      methods: codes.map((code) => ({
        operator: { code },
        charge: { type: "percentage", value: "2.0000" },
        instantCharge: { type: "percentage", value: "1.0000" },
        coinsMultiplier: "1.0000",
      })),
    },
  ];
  const uniform = [
    {
      settlementType: "INSTANT",
      uniformPricing: true,
      minimum: "10.00",
      maximum: "5000.00",
      methods: [
        { ...standard[0].methods[0], operator: { code: "CFG_legacy" } },
      ],
    },
  ];
  assert.deepEqual(
    applicableStandardRates(standard, uniform)[0].methods.map(
      (method) => method.operator.code,
    ),
    codes,
  );
  const changed = structuredClone(standard);
  changed[0].methods[1].charge.value = "1.5000";
  assert.deepEqual(applicableStandardRates(changed, uniform), []);
  assert.deepEqual(applicableStandardRates(standard, []), []);
  assert.deepEqual(
    applicableStandardRates(standard, [
      { ...uniform[0], uniformPricing: false },
    ]),
    [],
  );
  assert.equal(
    applicableStandardRates(standard, [
      { ...uniform[0], uniformPricing: false, methods: standard[0].methods },
    ]).length,
    1,
  );
});
