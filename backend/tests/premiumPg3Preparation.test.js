import assert from "node:assert/strict";
import { test } from "node:test";
import "../src/modules/auth/setupEnv.js";
import { createGatewayHealth } from "../src/modules/payments/payin/gatewayHealth.js";
import { createPayinRepository } from "../src/modules/payments/payin/payin.repository.js";
import { createPayinService, applicableStandardRates } from "../src/modules/payments/payin/payin.service.js";
import { gatewayCodes, getPayinGateway } from "../src/modules/payments/payin/payinGateways.js";
import { verifiedKycRows } from "../src/modules/kyc/productionKyc.fixture.js";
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
      if (sql.includes("SELECT decision.reason")) return [[{ review: null }]];
      if (sql.includes("SELECT v.verification_type")) return verifiedKycRows();
      if (sql.includes("FROM users u JOIN roles")) return [[{ schemeId: "5" }]];
      if (sql.includes("JOIN payment_gateway_configs g")) {
        assert.equal(args[0], "Diamond 4");
        assert.equal(args[1], "PREMIUM_PG_3");
        assert.equal(args[3], "5");
        assert.match(sql, /g\.enabled = 0/);
        return [databaseEnabled === 0 ? operators.map((code, i) => ({ serviceId: "6", operatorId: String(i + 1), operatorCode: code, operatorName: code })) : []];
      }
      if (sql.includes("FROM scheme_versions AS version")) {
        assert.deepEqual(args, ["6", "1", "2", "5"]);
        assert.match(sql, /FOR SHARE/);
        return [operators.map((code, i) => ({ versionId: "7", versionNumber: 2, serviceCode: "Diamond 4", operatorId: String(i + 1), operatorCode: code, approved: 1, configured,
          charge: { type: "percentage", value: code === "VISA" ? "1.5000" : "2.0000" },
          cashback: { type: "disabled" }, instantCharge: { type: "percentage", value: "0.5000" }, coinsMultiplier: "1.0000" }))];
      }
      assert.fail("Unexpected database query");
    },
  };
  return { async getConnection() { return connection; } };
}
test("prepared Premium 3 exposes distinct published rates but cannot create a payable calculation", async () => {
  const repository = createPayinRepository(fixture(), { env, gatewayCode: "PREMIUM_PG_3" });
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
    const repository = createPayinRepository(db, { env, gatewayCode: "PREMIUM_PG_3" });
    assert.deepEqual(await repository.listOffers("1", { preparationOnly: true }), []);
  }
  const repository = createPayinRepository(fixture(), { env: { ...env, NIXASOFT_PREMIUM_PG3_ENABLED: "true" }, gatewayCode: "PREMIUM_PG_3" });
  assert.deepEqual(await repository.listOffers("1", { preparationOnly: true }), []);
});
test("paused Premium gateway is absent from customer offers and cannot preview a payment", async () => {
  const contexts = new Map(gatewayCodes.map(code => [code, {
    gateway: getPayinGateway(code), repository: {
      async customerFor() {},
      async readCustomer() {},
      async listOffers(_id, options) {
        assert.equal(code, "PREMIUM_PG_3");
        assert.equal(options.preparationOnly, true);
        return [{ settlementType: "INSTANT" }];
      },
    },
    service: { preview() { assert.fail("Unavailable gateway must not preview"); } },
  }]));
  const service = createPayinService({}, { env, contexts, health: { available: async () => true } });
  const offers = await service.listGateways({ userId: "1" });
  assert.deepEqual(offers, []);
  await assert.rejects(service.preview({ gatewayCode: "PREMIUM_PG_3" }), { statusCode: 503 });
});


test("five standard rates are disclosed only when every rule applies to actual checkout", () => {
  const codes = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];
  const standard = [{ settlementType: "INSTANT", methods: codes.map(code => ({operator:{code},charge:{type:"percentage",value:"2.0000"},instantCharge:{type:"percentage",value:"1.0000"},coinsMultiplier:"1.0000"})) }];
  const uniform = [{ settlementType: "INSTANT", uniformPricing: true, minimum:"10.00", maximum:"5000.00", methods: [{ ...standard[0].methods[0], operator:{code:"CFG_legacy"}}] }];
  assert.deepEqual(applicableStandardRates(standard, uniform)[0].methods.map(method=>method.operator.code),codes);
  const changed = structuredClone(standard); changed[0].methods[1].charge.value="1.5000";
  assert.deepEqual(applicableStandardRates(changed, uniform),[]);
  assert.deepEqual(applicableStandardRates(standard, []),[]);
  assert.deepEqual(applicableStandardRates(standard, [{...uniform[0],uniformPricing:false}]),[]);
  assert.equal(applicableStandardRates(standard,[{...uniform[0],uniformPricing:false,methods:standard[0].methods}]).length,1);
});

test("incomplete non-uniform offers do not query impossible standard displays", async () => {
  const enabled = { ...env, PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "true",
    NIXASOFT_SILVER_PG_5_ENABLED: "true", NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-test-token",
    NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test", NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/invoice",
    NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "Silver-5", PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PG5_MIN_AMOUNT: "100", PAYTEAM_PG5_MAX_AMOUNT: "5000", PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24",
    PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"UPI":"UPI"}' };
  const mode = { settlementType: "INSTANT", uniformPricing: false, methods: [{ operator: { code: "UPI" } }] };
  let fallbackReads = 0;
  const repository = {
    async customerFor() {},
    async listOffers() { return [mode]; },
    async listPublishedStandardRates() { fallbackReads++; return []; },
  };
  const contexts = new Map([["SILVER_PG_5", { gateway: getPayinGateway("SILVER_PG_5"), repository }]]);
  const service = createPayinService({}, { env: enabled, contexts, health: { available: async () => true } });
  const offers = await service.listGateways({ userId: "1" });
  assert.equal(offers.length, 1);
  assert.deepEqual(offers[0].modes, [mode]);
  assert.deepEqual(offers[0].displayModes, []);
  assert.equal(fallbackReads, 0);
  mode.uniformPricing = true;
  await service.listGateways({ userId: "1" });
  assert.equal(fallbackReads, 1);
});


test("gateway selection independently honours scheme permission and technical configuration", async () => {
  const enabled = { ...env, PAYTEAM_SILVER_PG5_ROUTES_ENABLED: "true",
    NIXASOFT_SILVER_PG_5_ENABLED: "true", NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-test-token",
    NIXASOFT_CHECKOUT_ALLOWED_HOSTS: "checkout.test", NIXASOFT_ADD_MONEY_REDIRECT_URL: "https://merchant.test/invoice",
    NIXASOFT_SILVER_PG_5_STATUS_SERVICE: "Silver-5", PAYTEAM_PG5_CHECKOUT_METHODS_CONFIRMED: "true",
    PAYTEAM_PG5_MIN_AMOUNT: "100", PAYTEAM_PG5_MAX_AMOUNT: "5000", PAYTEAM_PG5_T1_MIN_DELAY_HOURS: "24",
    PAYTEAM_PG5_PROVIDER_MODE_MAP: '{"UPI":"UPI"}' };
  const mode = { settlementType: "INSTANT", methods: [{ operator: { code: "UPI" } }] };
  let allowed = true;
  let reads = 0;
  const contexts = new Map([["SILVER_PG_5", {
    gateway: getPayinGateway("SILVER_PG_5"),
    repository: {
      async customerFor() {},
      async readCustomer() {},
      async listOffers() { reads++; return allowed ? [mode] : []; },
    },
  }]]);
  const cache = new Map();
  const health = createGatewayHealth(async () => ({
    get: async key => cache.get(key) ?? null,
    set: async (key, value, options) => {
      assert.equal(options, undefined, "gateway outage must not expire automatically");
      cache.set(key, value);
    },
  }), () => "test");
  const service = createPayinService({}, { env: enabled, contexts, health });
  const list = async () => (await service.listGateways({ userId: "1" })).map(item => item.gatewayCode);
  assert.deepEqual(await list(), ["SILVER_PG_5"]);
  const beforeOutage = reads;
  await health.observe("SILVER_PG_5", { reason: "SERVICE_REJECTED", httpStatus: 403, providerStatus: "ERR" });
  assert.deepEqual(await list(), []);
  assert.equal(reads, beforeOutage);
  cache.delete("test:payin:outage:SILVER_PG_5"); // Simulate confirmed recovery.
  assert.deepEqual(await list(), ["SILVER_PG_5"]);
  allowed = false;
  assert.deepEqual(await list(), []);
  enabled.NIXASOFT_SILVER_PG_5_ENABLED = "false";
  allowed = true;
  const before = reads;
  assert.deepEqual(await list(), []);
  assert.equal(reads, before);
  enabled.NIXASOFT_SILVER_PG_5_ENABLED = "true";
  assert.deepEqual(await list(), ["SILVER_PG_5"]);
  allowed = false;
  assert.deepEqual(await list(), []);
});
