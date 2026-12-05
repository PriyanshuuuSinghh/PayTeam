import assert from "node:assert/strict";
import { test } from "node:test";
import "../auth/setupEnv.js";
import { createSilverPg5Repository } from "./shared/payin.repository.js";
import { createPayinService } from "./payin.service.js";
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
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async execute(sql, args) {
      if (sql.includes("FROM users u JOIN roles")) return [[{ schemeId: "5" }]];
      if (sql.includes("JOIN payment_gateway_configs g")) {
        assert.equal(args[0], "Diamond 4");
        assert.equal(args[1], "PREMIUM_PG_3");
        assert.equal(args[3], "5");
        assert.match(sql, /g\.enabled = 0/);
        return [databaseEnabled === 0 ? operators.map((code, i) => ({ serviceId: "6", operatorId: String(i + 1), operatorCode: code, operatorName: code })) : []];
      }
      if (sql.includes("FROM scheme_versions AS version")) {
        const code = operators[Number(args[1]) - 1];
        return [[{ versionId: "7", versionNumber: 2, serviceCode: "Diamond 4", operatorCode: code, approved: 1, configured,
          charge: { type: "percentage", value: code === "VISA" ? "1.5000" : "2.0000" },
          cashback: { type: "disabled" }, instantCharge: { type: "percentage", value: "0.5000" }, coinsMultiplier: "1.0000" }]];
      }
      assert.fail("Unexpected database query");
    },
  };
  return { async getConnection() { return connection; } };
}
test("prepared Premium 3 exposes distinct published rates but cannot create a payable calculation", async () => {
  const repository = createSilverPg5Repository(fixture(), { env, gatewayCode: "PREMIUM_PG_3" });
  const offers = await repository.listOffers("1", { preparationOnly: true });
  assert.equal(offers.length, 2);
  assert.equal(offers[0].minimum, "100.00");
  assert.deepEqual(offers[0].methods.map(x => x.charge.value), ["1.5000", "2.0000"]);
  assert.deepEqual(await repository.listOffers("1"), []);
  await assert.rejects(repository.calculate({ customerId: "1", serviceCode: "ADD_MONEY", requestedAmount: "101.00",
    context: { gatewayCode: "PREMIUM_PG_3", settlementType: "INSTANT" } }), { code: "PG5_POLICY_UNAVAILABLE" });
});
test("prepared rates are hidden if scheme is unpublished or gateway is not explicitly disabled", async () => {
  for (const db of [fixture({ configured: 0 }), fixture({ databaseEnabled: 1 })]) {
    const repository = createSilverPg5Repository(db, { env, gatewayCode: "PREMIUM_PG_3" });
    assert.deepEqual(await repository.listOffers("1", { preparationOnly: true }), []);
  }
  const repository = createSilverPg5Repository(fixture(), { env: { ...env, NIXASOFT_PREMIUM_PG3_ENABLED: "true" }, gatewayCode: "PREMIUM_PG_3" });
  assert.deepEqual(await repository.listOffers("1", { preparationOnly: true }), []);
});
test("prepared gateway is marked unavailable and cannot preview a payment", async () => {
  const contexts = new Map(gatewayCodes.map(code => [code, {
    gateway: getPayinGateway(code), repository: {
      async customerFor() {},
      async listPublishedStandardRates() { return []; },
      async listOffers(_id, options) {
        assert.equal(code, "PREMIUM_PG_3");
        assert.equal(options.preparationOnly, true);
        return [{ settlementType: "INSTANT" }];
      },
    },
    service: { preview() { assert.fail("Unavailable gateway must not preview"); } },
  }]));
  const service = createPayinService({}, { env, contexts });
  const offers = await service.listGateways({ userId: "1" });
  assert.equal(offers.length, 1);
  assert.equal(offers[0].gatewayCode, "PREMIUM_PG_3");
  assert.equal(offers[0].available, false);
  await assert.rejects(service.preview({ gatewayCode: "PREMIUM_PG_3" }), { statusCode: 503 });
});

const standardCodes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
const displayRows = standardCodes.map((operatorCode, index) => ({
  versionId: "24", operatorId: String(index + 1), operatorCode, operatorName: operatorCode,
  charge: { type: "percentage", value: (index + 1) + ".0000" },
  cashback: { type: "disabled" }, commission: { type: "disabled" },
  instantCharge: { type: "percentage", value: "0.5000" }, coinsMultiplier: "1.0000",
}));
function publishedFixture(rows) {
  return { async getConnection() { return {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async execute(sql, args) {
      if (sql.includes("FROM users u JOIN roles")) return [[{ schemeId: "5" }]];
      assert.match(sql, /v.status='published'/);
      assert.match(sql, /ss.status=1/);
      assert.doesNotMatch(sql, /m\.status\s*=\s*1/);
      assert.deepEqual(args, ["Silver 5", "SILVER_PG_5", "nixa-silver-5", 1, "5", ...standardCodes]);
      return [rows];
    },
  }; } };
}
test("customer display reads all five standard published prices, including staged mappings, without making a quote", async () => {
  const repository = createSilverPg5Repository(publishedFixture([...displayRows].reverse()), { env: {}, gatewayCode: "SILVER_PG_5" });
  const rates = await repository.listPublishedStandardRates("1");
  assert.equal(rates.length, 2);
  assert.deepEqual(rates[0].methods.map(method => method.operator.code), standardCodes);
  assert.deepEqual(rates[1].methods.map(method => method.charge.value), ["1.0000", "2.0000", "3.0000", "4.0000", "5.0000"]);
  assert.ok(rates[0].methods.every(method => method.instantCharge === null));
  assert.ok(rates[1].methods.every(method => method.instantCharge.value === "0.5000"));
});
test("incomplete or ambiguous published rates are not displayed as a complete five-operator table", async () => {
  for (const rows of [displayRows.slice(0, 4), [...displayRows, displayRows[0]],
    displayRows.map((row, i) => i === 4 ? { ...row, versionId: "25" } : row)]) {
    const repository = createSilverPg5Repository(publishedFixture(rows), { env: {}, gatewayCode: "SILVER_PG_5" });
    assert.deepEqual(await repository.listPublishedStandardRates("1"), []);
  }
});
test("live checkout modes are kept separate from the standard published display", async () => {
  const liveEnv = {
    PAYTEAM_PAYIN_ROUTES_ENABLED: "true",
    NIXASOFT_SILVER_PG_5_ENABLED: "true", NIXASOFT_SILVER_PG_5_API_TOKEN: "test-token",
    NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test",
    NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/invoice",
    NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "Silver-5",
    PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true", PAYTEAM_PG5_MIN_AMOUNT: "10", PAYTEAM_PG5_MAX_AMOUNT: "1000",
    PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24", PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"test-mode":"VISA"}',
  };
  const publishedModes = await createSilverPg5Repository(publishedFixture(displayRows), { env: {}, gatewayCode: "SILVER_PG_5" }).listPublishedStandardRates("1");
  const oldModes = publishedModes.map(mode => ({ ...mode, methods: [{ ...mode.methods[0], operator: { id: "6", code: "CFG_legacy", name: "credit-card" } }] }));
  let liveModes = oldModes;
  const contexts = new Map(gatewayCodes.map(code => [code, {
    gateway: getPayinGateway(code), repository: {
      async customerFor() {},
      async listOffers() { return liveModes; },
      async listPublishedStandardRates() { return publishedModes; },
    },
  }]));
  const service = createPayinService({}, { env: liveEnv, contexts });
  let [offer] = await service.listGateways({ userId: "1" });
  assert.equal(offer.gatewayCode, "SILVER_PG_5");
  assert.equal(offer.available, true);
  assert.equal(offer.publishedRatesActive, false);
  assert.equal(offer.publishedModes[0].methods.length, 5);
  assert.equal(offer.modes[0].methods[0].operator.code, "CFG_legacy");
  liveModes = publishedModes.map(mode => ({ ...mode, minimum: "10.00", maximum: "1000.00", methods: [...mode.methods].reverse() }));
  [offer] = await service.listGateways({ userId: "1" });
  assert.equal(offer.publishedRatesActive, true);
  liveModes = [];
  [offer] = await service.listGateways({ userId: "1" });
  assert.equal(offer.available, false);
  assert.equal(offer.publishedRatesActive, false);
  assert.equal(offer.publishedModes.length, 2);
});
