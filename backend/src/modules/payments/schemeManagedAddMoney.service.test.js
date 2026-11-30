import assert from "node:assert/strict";
import { test } from "node:test";
import { createSchemeManagedAddMoneyService } from "./schemeManagedAddMoney.service.js";

const calculation = {
  scheme: { id: "7", code: "DEFAULT", name: "Default" },
  schemeVersion: { id: "19", number: 3, configurationReference: "28", revision: 2 },
  selectedGateway: { code: "SILVER_PG_5", operationallyAvailable: true },
  requestedAmount: "100.00", totalCustomerPayable: "103.50", netMainWalletCredit: "100.00",
  cashback: { amount: "2.00" }, rewardPoints: "20", currency: "INR", charges: [], taxes: [], totalCharges: "3.50", totalTaxes: "0.00",
};
function setup() {
  const calls = [];
  const stored = new Map();
  const repository = {
    async findIdempotentAddMoney({ userId, idempotencyKey }) { return stored.get(`${userId}:${idempotencyKey}`) || null; },
    async persistAddMoneyInitiation(tx) {
      const key = `${tx.user_id}:${tx.idempotency_key}`;
      if (stored.has(key)) return { created: false, transaction: stored.get(key) };
      const value = { ...tx, id: "55" }; stored.set(key, value); calls.push(["persist", value]);
      return { created: true, transaction: value };
    },
    async updateAddMoneyInitiation(id, patch) {
      const value = [...stored.values()].find((item) => item.request_id === id);
      Object.assign(value, patch); calls.push(["update", patch]); return value;
    },
  };
  const provider = { async assertReady() { calls.push(["ready"]); }, async initiate(input) { calls.push(["provider", input]); return { orderId: "ORDER-1", gatewayOrderId: "GATEWAY-1", providerRequestId: input.requestId, paymentUrl: "https://checkout.example/pay" }; } };
  const service = createSchemeManagedAddMoneyService({ repository, calculationService: { async calculate(input) { calls.push(["calculate", input]); return calculation; } }, providerResolver(code) { calls.push(["resolve", code]); return provider; }, requestId: () => "req-1", now: () => new Date("2026-11-29T10:00:00.000Z") });
  return { service, calls };
}
const request = { actorId: "12", customer: { name: "Customer", phone: "9876543210", email: "c@example.com" }, amount: "100.00", redirectUrl: "https://merchant.example/return", idempotencyKey: "key-12345678" };

test("Scheme Manager calculation selects PG5, snapshots pricing and initiates for payable amount", async () => {
  const { service, calls } = setup();
  const result = await service.initiate(request);
  assert.equal(result.gateway, "SILVER_PG_5");
  assert.equal(result.amount, "103.50");
  assert.equal(result.walletCredit, "100.00");
  assert.equal(result.cashback, "2.00");
  assert.equal(result.status, "PENDING");
  assert.equal(calls.find(([kind]) => kind === "provider")[1].amount, "103.50");
  assert.equal(calls.find(([kind]) => kind === "persist")[1].scheme_version_id, "19");
  assert.equal(calls.find(([kind]) => kind === "persist")[1].calculation_snapshot, calculation);
});

test("Scheme Manager initiation refuses unavailable gateway before persistence", async () => {
  const { service } = setup();
  const blocked = createSchemeManagedAddMoneyService({ repository: { async findIdempotentAddMoney() { return null; }, async persistAddMoneyInitiation() { throw new Error("must not persist"); } }, calculationService: { async calculate() { return { ...calculation, selectedGateway: { code: "SILVER_PG_5", operationallyAvailable: false } }; } }, providerResolver() { throw new Error("must not resolve"); } });
  await assert.rejects(blocked.initiate(request), { code: "PAYMENT_CAPABILITY_UNAVAILABLE" });
});
