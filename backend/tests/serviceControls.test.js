import { test } from "node:test";
import assert from "node:assert/strict";
import { createGatewayHealth } from "../src/modules/payments/payin/gatewayHealth.js";
import { createPayinLifecycle } from "../src/modules/payments/payin/payinLifecycle.service.js";
import model from "../src/modules/scheme-management/schemeManagement.model.js";
import pricing from "../src/modules/scheme-management/schemePricing.model.js";
import { getPublicationReview, publishVersion } from "../src/modules/scheme-management/schemePublication.service.js";

test("provider rejection blocks direct preview and initiation across instances for one gateway", async () => {
  const cache = new Map();
  const redis = {
    get: key => cache.get(key) ?? null,
    set(key, value, options) {
      assert.equal(options, undefined, "outage must not expire automatically");
      cache.set(key, value);
    },
  };
  const instance = () => createGatewayHealth(async () => redis, () => "test");
  const code = "SILVER_PG_5";
  await instance().observe(code, { reason: "AMOUNT_REJECTED", httpStatus: 403 });
  assert.equal(await instance().available(code), true);
  await instance().observe(code, { reason: "SERVICE_REJECTED", httpStatus: 403, providerStatus: "ERR" });
  const health = instance();
  assert.equal(await health.available("SILVER_PG_1"), true);
  const service = createPayinLifecycle({ health, repository: { findByKey: async () => null } });
  const input = { userId: "52", amount: "100.00", idempotencyKey: "test-payment-0001" };
  await assert.rejects(service.preview(input), { code: "PG5_UNAVAILABLE" });
  await assert.rejects(service.initiate(input), { code: "PG5_UNAVAILABLE" });
  await instance().observe(code, { reason: "AMOUNT_REJECTED", httpStatus: 403 });
  assert.equal(await instance().available(code), false);
  // Recovery is explicitly confirmed by operations, not assumed after a timeout.
  cache.delete("test:payin:outage:" + code);
  assert.equal(await instance().available(code), true);
});

test("unavailable shared health storage fails closed", async () => {
  const health = createGatewayHealth(async () => { throw Error("offline"); }, () => "test");
  assert.equal(await health.available("SILVER_PG_2"), false);
});

test("service review binds the token and preserves unrelated unpublished edits", async t => {
  const uuid = "04ae329c-1f17-41cf-bc32-012345678900";
  const draft = { id: "2", status: "draft" };
  const old = { id: "1", status: "published" };
  const row = { serviceId: "10", serviceName: "BBPS", serviceCode: "BBPS", status: 1,
    operatorId: "4", operatorCode: "CREDIT_CARD", operatorName: "Credit Card", approved: 1,
    cashback: { type: "disabled" }, commission: { type: "disabled" }, instantCharge: null,
    charge: { type: "flat", value: "5.00" }, coinsMultiplier: "1.0000" };
  const other = { serviceId: "11", serviceName: "Other", status: 0, operatorId: null };
  const queries = [];
  const db = { async execute(sql, args) { queries.push([sql, args]); } };
  const mock = (obj, key, fn) => t.mock.method(obj, key, fn);
  mock(model, "transaction", fn => fn(db));
  mock(model, "findScheme", () => ({ id: "1" }));
  mock(model, "findVersion", () => draft);
  mock(model, "findServiceIdentity", () => ({ serviceId: "10", name: "BBPS", uuid }));
  mock(model, "listPublicationDomains", () => [draft, old]);
  mock(model, "findLatestVersion", (_, status) => status === "draft" ? draft : old);
  mock(model, "latestSchemeAudit", () => ({ revision: "9" }));
  mock(model, "insertDraft", () => ({ id: "3", versionNumber: 3 }));
  mock(model, "appendAudit", () => {});
  mock(pricing, "versionConfiguration", (_, id) => id === "2" ? [row, other] : []);
  mock(pricing, "publicationRows", (_, id, serviceId) => serviceId === "10" ? [row] : [row, other]);
  mock(pricing, "publishVersion", (_, scheme, id, actor, serviceId) => {
    assert.equal(serviceId, "10");
    return ["1"];
  });
  const review = await getPublicationReview("1", "2", uuid);
  assert.ok(review.token, review.blocker);
  assert.deepEqual(review.changes.map(item => item.serviceId), ["10"]);
  await assert.rejects(publishVersion("1", "2", "4", { reviewToken: review.token }), { statusCode: 409 });
  await publishVersion("1", "2", "4", { reviewToken: review.token, serviceUuid: uuid });
  assert.deepEqual(queries.map(([, args]) => args), [
    ["3","2"], ["3","2"], ["2","10"], ["2","10"], ["2","1","10"], ["2","1","10"],
  ]);
});
