import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePaise, calculateCoins, calculateOperatorCharges } from "../money.js";
import { transitionPaymentStatus } from "../paymentState.js";
import { createSchemeService } from "../../schemes/scheme.service.js";
import { createProductContracts } from "../operations/productContracts.service.js";
import { SERVICE_CATALOGUE, validateServiceOperator } from "../../schemes/serviceCatalogue.js";
import { createPaymentStatusService } from "../operations/paymentStatus.service.js";
import { createReconciliationService } from "../operations/reconciliation.service.js";
import { createPayoutProvider } from "../payout/payout.provider.js";
import { createCreditCardBillProvider } from "../credit-card-bill-2/bill.provider.js";
import { createPayoutService } from "../payout/payout.service.js";
import { createCreditCardBill2Service } from "../credit-card-bill-2/creditCardBill2.service.js";

test("money uses integer paise and requires an explicit rounding decision", () => {
  assert.equal(parsePaise("10.25"), 1025n);
  assert.throws(() => parsePaise(10.25), { code: "VALIDATION_ERROR" });
  assert.throws(() => calculateOperatorCharges({ amount: "100.00", serviceCharge: { type: "flat", value: 1.25 } }), { code: "VALIDATION_ERROR" });
  assert.throws(() => parsePaise("1.001"), { code: "VALIDATION_ERROR" });
  assert.throws(() => calculateOperatorCharges({ amount: "0.01", serviceCharge: { type: "percentage", value: "1" } }), { code: "ROUNDING_POLICY_UNRESOLVED" });
});

test("charges and each ancestor commission use original amount; instant mode is optional", () => {
  const base = { amount: "100.00", serviceCharge: { type: "percentage", value: "1" }, commissions: [
    { userId: 8, hierarchyLevel: 1, type: "flat", value: "2.00" },
    { userId: 7, hierarchyLevel: 2, type: "percentage", value: "0.5" },
  ] };
  const t1 = calculateOperatorCharges(base);
  assert.equal(t1.serviceChargePaise, "100");
  assert.equal(t1.commissions[0].amountPaise, "200");
  assert.equal(t1.commissions[1].amountPaise, "50");
  assert.equal(t1.settlementMode, "T_PLUS_1");
  const instant = calculateOperatorCharges({ ...base, instantCharge: { type: "flat", value: "3.00" } });
  assert.equal(instant.instantChargePaise, "300");
  assert.equal(instant.settlementMode, "INSTANT");
});

test("Coins calculations preserve exact six-decimal precision and stay separate from commissions", () => {
  assert.equal(calculateCoins(100_000n, "1"), "1000.000000");
  assert.equal(calculateCoins(100_000n, "0.5"), "500.000000");
  assert.equal(calculateCoins(200_000n, "0.5"), "1000.000000");
  assert.equal(calculateCoins(100_000n, "1.25"), "1250.000000");
  assert.equal(calculateCoins(100_000n, "0"), "0.000000");
  assert.equal(calculateCoins(1n, "0.0001"), "0.000001");
  assert.throws(() => calculateCoins(100n, "-1"), { code: "PAYMENT_COINS_INVALID" });
  assert.throws(() => calculateCoins(100n, "1.00001"), { code: "PAYMENT_COINS_INVALID" });
  const configured = calculateOperatorCharges({ amount: "1000.00", serviceCharge: { type: "flat", value: "1.00" },
    coinsMultiplier: "0.5", commissions: [{ userId: 8, hierarchyLevel: 1, type: "flat", value: "2.00" }] });
  assert.equal(configured.coinsEarned, "500.000000");
  assert.equal(configured.commissions[0].amountPaise, "200");
});

test("payment status cannot downgrade success to pending or overwrite terminal outcomes", () => {
  assert.equal(transitionPaymentStatus("SUCCESS", "PENDING"), "SUCCESS");
  assert.equal(transitionPaymentStatus("SUCCESS", "FAILED"), "SUCCESS");
  assert.equal(transitionPaymentStatus("FAILED", "SUCCESS"), "FAILED");
  assert.equal(transitionPaymentStatus("PENDING", "SUCCESS"), "SUCCESS");
});

test("scheme service validates scoped service/operator configuration and delegates persistence", async () => {
  const queries = [];
  const schemeRows = [{ id: 3, name: "Diamond 4", isDefault: true, privateCommissionRate: "secret" }];
  const service = createSchemeService({
    async listAvailableSchemesForUser(userId) { queries.push(["user-list", userId]); return schemeRows; },
    async listAllSchemes() { queries.push(["admin-list"]); return schemeRows; },
    async findSafeConfigurationForUser(value) { queries.push(["safe-config", value]); return { schemeId: 3, serviceCharge: { type: "flat", value: "1.00" }, instantCharge: null, commissions: [{ hierarchyLevel: 1, type: "flat", value: "999.00" }], secret: "private" }; },
    async findApplicableConfiguration(value) { queries.push(["internal-config", value]); return { schemeId: 3, serviceCode: value.serviceCode, operator: value.operator }; },
    async setApplicableConfiguration(value) { queries.push(["set-config", value]); return value; },
    async createScheme(value) { return value; },
    async renameScheme(id, name) { return { id, name, isDefault: false }; }, async setDefaultScheme(id) { return { id, name: "Gold", isDefault: true }; }, async assignScheme(value) { return value; }, async findAssignedScheme() { return schemeRows[0]; },
  });
  assert.deepEqual(await service.listForUser("52"), [{ id: 3, name: "Diamond 4", isDefault: true }]);
  assert.deepEqual(queries[0], ["user-list", 52]);
  assert.deepEqual(await service.listAll(), [{ id: 3, name: "Diamond 4", isDefault: true }]);
  assert.deepEqual(await service.getAssigned("52"), { id: 3, name: "Diamond 4", isDefault: true });
  const config = await service.getConfiguration("52", "Diamond 4", "UPI");
  assert.equal(config.schemeId, 3);
  assert.deepEqual(queries.find(([key]) => key === "safe-config"), ["safe-config", { userId: 52, serviceCode: "Diamond 4", operator: "UPI" }]);
  assert.equal("commissions" in config, false);
  assert.equal("secret" in config, false);
  await assert.rejects(service.getConfiguration("52", "Diamond 4", "UNKNOWN"), { code: "OPERATOR_INVALID" });
  await assert.deepEqual(await service.create({ name: "Diamond 4", isDefault: true }), { name: "Diamond 4", isDefault: true });
  await assert.rejects(service.create({ name: "   " }), { code: "VALIDATION_ERROR" });
  assert.deepEqual(await service.setDefault("3"), { id: 3, name: "Gold", isDefault: true });
  assert.equal((await service.assign("1", "52", "3")).actorId, 1);
  const savedConfig = await service.setConfiguration(3, "Diamond 4", "UPI", {
    serviceCharge: { type: "percentage", value: "1.25" },
    instantCharge: null,
    commissions: [{ hierarchyLevel: 1, type: "flat", value: "2.00" }],
  }, "1");
  assert.equal(savedConfig.configuration.commissions[0].hierarchyLevel, 1);
  await assert.rejects(service.setConfiguration(3, "Diamond 4", "UPI", {
    serviceCharge: { type: "flat", value: 1 }, instantCharge: null, commissions: [],
  }, "1"), { code: "RATE_CONFIGURATION_INVALID" });
  await assert.rejects(service.setConfiguration(3, "Silver 1", "UPI", { serviceCharge: { type: "flat", value: "1" }, commissions: [] }, "1"), { code: "OPERATOR_INVALID" });
});

test("service catalogue preserves names and only declares confirmed provider mappings/operators", () => {
  assert.equal(SERVICE_CATALOGUE.length, 28);
  assert.deepEqual(SERVICE_CATALOGUE.filter((service) => service.provider).map(({ id, provider }) => [id, provider]), [
    ["Silver 1", "Nixa Silver 1"], ["Diamond 3", "Nixa Silver 2"],
    ["Diamond 4", "Nixa Premium 3 / NixaSoft Premium PG 3"],
    ["Silver 3", "Nixa Silver 3"], ["Premium 5", "Nixa Premium 4"],
    ["Silver 4", "Nixa Silver 4"], ["Silver 5", "Nixa Silver 5"],
    ["Platinum 2", "Pinlab Yana Grocery"],
  ]);
  assert.deepEqual(SERVICE_CATALOGUE.find((service) => service.id === "Diamond 4").operators, ["MASTERCARD", "RUPAY", "VISA", "UPI"]);
  assert.equal(validateServiceOperator("Diamond 4", "UPI"), true);
  assert.equal(validateServiceOperator("Silver 1", "UPI"), false);
  assert.equal(validateServiceOperator("Diamond 4", "NOT_MAPPED"), false);
});

test("Payout and Bill 2 contracts require idempotency and return NOT_CONFIGURED without provider adapters", async () => {
  const repository = {
    async findIdempotentPayout() { return null; },
    async findIdempotentBillEnquiry() { return null; },
  };
  const products = createProductContracts(repository);
  await assert.rejects(products.createPayout({ actorId: "52", beneficiaryId: "b", amount: "1" }), { code: "IDEMPOTENCY_KEY_REQUIRED" });
  await assert.rejects(products.createPayout({ actorId: "52", beneficiaryId: "b", amount: "1", idempotencyKey: "key-12345678" }), { code: "NOT_CONFIGURED", statusCode: 503 });
  await assert.rejects(products.createBillEnquiry({ actorId: "52", customerReference: "customer-reference", idempotencyKey: "key-12345678" }), { code: "NOT_CONFIGURED", statusCode: 503 });
});

test("Payout and Bill 2 use separate injected client/mapper boundaries, never PG3", async () => {
  const calls = [];
  const payoutProvider = createPayoutProvider({
    client: { async initiatePayout(request) { calls.push(["payout-client", request]); return { raw: "opaque" }; } },
    mapper: { payoutRequest(command) { return { mapped: command.payout.id }; }, payoutResponse() { return { status: "PENDING", providerReference: "internal-ref" }; } },
  });
  const billProvider = createCreditCardBillProvider({
    client: { async enquireBill(request) { calls.push(["bill-client", request]); return { raw: "opaque" }; } },
    mapper: { enquiryRequest(command) { return { reference: command.customerReference }; }, enquiryResponse() { return { snapshot: { amount: "opaque-normalized-data" } }; } },
  });
  assert.deepEqual(await payoutProvider.initiatePayout({ payout: { id: 15 } }), { status: "PENDING", providerReference: "internal-ref" });
  assert.deepEqual(await billProvider.enquireBill({ customerReference: "ref" }), { snapshot: { amount: "opaque-normalized-data" } });
  assert.deepEqual(calls, [["payout-client", { mapped: 15 }], ["bill-client", { reference: "ref" }]]);
});

test("payout persists before provider initiation and replays idempotently within the owner scope", async () => {
  const records = new Map();
  let providerCalls = 0;
  let beneficiaryChecks = 0;
  const keyOf = ({ userId, operation, idempotencyKey }) => `${userId}:${operation}:${idempotencyKey}`;
  const repository = {
    async findIdempotentPayout(scope) { return records.get(keyOf(scope)) || null; },
    async findBeneficiaryForUser({ userId, beneficiaryId }) { return String(userId) === "52" && beneficiaryId === "beneficiary-1" ? { id: beneficiaryId, user_id: userId } : null; },
    async assertPayoutBeneficiaryEligible() { beneficiaryChecks++; },
    async persistPayout(transaction) {
      const key = keyOf({ userId: transaction.user_id, operation: transaction.operation, idempotencyKey: transaction.idempotency_key });
      if (records.has(key)) return { created: false, transaction: records.get(key) };
      const stored = { ...transaction, id: 7 };
      records.set(key, stored);
      return { created: true, transaction: stored };
    },
    async updatePayout(requestId, patch) {
      const stored = [...records.values()].find((record) => record.request_id === requestId);
      Object.assign(stored, patch);
      return stored;
    },
  };
  const provider = { assertConfigured() {}, async initiatePayout({ payout }) { assert.equal(records.size, 1); assert.equal(payout.status, "PENDING"); providerCalls++; return { status: "PENDING", providerReference: "opaque-reference" }; } };
  const service = createPayoutService({ repository, provider, requestId: () => "payout-request-1" });
  const command = { userId: "52", beneficiaryId: "beneficiary-1", amount: "10.00", idempotencyKey: "payout-key-1234" };
  const first = await service.createPayout(command);
  const replay = await service.createPayout(command);
  assert.equal(first.status, "PENDING");
  assert.equal(replay.replayed, true);
  assert.equal(first.payoutId, replay.payoutId);
  assert.equal(providerCalls, 1);
  assert.equal(beneficiaryChecks, 1);
  await assert.rejects(service.createPayout({ ...command, amount: "11.00" }), { code: "IDEMPOTENCY_KEY_REUSED", statusCode: 409 });
});

test("payout timeout becomes UNKNOWN and replay does not initiate another provider request", async () => {
  const records = new Map();
  let providerCalls = 0;
  const repository = {
    async findIdempotentPayout({ idempotencyKey }) { return records.get(idempotencyKey) || null; },
    async findBeneficiaryForUser() { return { id: "beneficiary-1" }; },
    async assertPayoutBeneficiaryEligible() {},
    async persistPayout(transaction) { const stored = { ...transaction, id: 8 }; records.set(transaction.idempotency_key, stored); return { created: true, transaction: stored }; },
    async updatePayout(requestId, patch) { const stored = [...records.values()].find((record) => record.request_id === requestId); Object.assign(stored, patch); return stored; },
  };
  const service = createPayoutService({ repository, provider: { assertConfigured() {}, async initiatePayout() { providerCalls++; throw new Error("timeout details are private"); } } });
  const command = { userId: "52", beneficiaryId: "beneficiary-1", amount: "10.00", idempotencyKey: "payout-key-1234" };
  await assert.rejects(service.createPayout(command), { code: "PAYMENT_CAPABILITY_UNAVAILABLE" });
  const replay = await service.createPayout(command);
  assert.equal(replay.status, "UNKNOWN");
  assert.equal(replay.reconciliation_required, true);
  assert.equal(providerCalls, 1);
});

test("credit card bill enquiry and payment use owner-scoped persisted snapshots and separate provider methods", async () => {
  const enquiries = new Map();
  const payments = new Map();
  const providerCalls = [];
  const repository = {
    async findIdempotentBillEnquiry({ idempotencyKey }) { return enquiries.get(idempotencyKey) || null; },
    async persistBillEnquiry(enquiry) { const stored = { ...enquiry, id: "enquiry-1" }; enquiries.set(enquiry.idempotency_key, stored); return { created: true, enquiry: stored }; },
    async updateBillEnquiry(requestId, patch) { const stored = [...enquiries.values()].find((item) => item.request_id === requestId); Object.assign(stored, patch); return stored; },
    async findBillEnquiryForUser({ userId, enquiryId }) { const enquiry = [...enquiries.values()].find((item) => item.id === enquiryId && String(item.user_id) === String(userId)); return enquiry || null; },
    async findIdempotentBillPayment({ idempotencyKey }) { return payments.get(idempotencyKey) || null; },
    async persistBillPayment(payment) { const stored = { ...payment, id: "bill-payment-1" }; payments.set(payment.idempotency_key, stored); return { created: true, payment: stored }; },
    async updateBillPayment(requestId, patch) { const stored = [...payments.values()].find((item) => item.request_id === requestId); Object.assign(stored, patch); return stored; },
    async findBillPaymentForUser({ userId, paymentId }) { const payment = [...payments.values()].find((item) => item.id === paymentId && String(item.user_id) === String(userId)); return payment || null; },
  };
  const provider = {
    assertConfigured() {},
    async enquireBill(command) { providerCalls.push(["enquiry", command]); return { normalizedSnapshot: "opaque-provider-mapped-data" }; },
    async initiateBillPayment(command) { providerCalls.push(["payment", command]); return { status: "PENDING", providerReference: "opaque-reference" }; },
  };
  const service = createCreditCardBill2Service({ repository, provider, requestId: (() => { let count = 0; return () => `bill-request-${++count}`; })() });
  const enquiryCommand = { userId: "52", customerReference: "customer-ref", idempotencyKey: "bill-enquiry-key" };
  const enquiry = await service.createEnquiry(enquiryCommand);
  const replayedEnquiry = await service.createEnquiry(enquiryCommand);
  assert.equal(enquiries.get(enquiryCommand.idempotencyKey).customer_reference, undefined);
  assert.match(enquiries.get(enquiryCommand.idempotencyKey).customer_reference_hash, /^[a-f0-9]{64}$/);
  assert.equal(enquiry.status, "COMPLETED");
  assert.deepEqual(replayedEnquiry.snapshot, enquiry.snapshot);
  assert.equal(replayedEnquiry.replayed, true);
  assert.equal(providerCalls.filter(([kind]) => kind === "enquiry").length, 1);
  await assert.rejects(service.getEnquiry({ userId: "99", enquiryId: enquiry.enquiryId }), { code: "NOT_FOUND", statusCode: 404 });

  const paymentCommand = { userId: "52", enquiryId: enquiry.enquiryId, idempotencyKey: "bill-payment-key" };
  const payment = await service.createPayment(paymentCommand);
  const replayedPayment = await service.createPayment(paymentCommand);
  assert.equal(payment.status, "PENDING");
  assert.equal(replayedPayment.replayed, true);
  assert.equal(replayedPayment.paymentId, payment.paymentId);
  assert.equal(providerCalls.filter(([kind]) => kind === "payment").length, 1);
  await assert.rejects(service.getPayment({ userId: "99", paymentId: payment.paymentId }), { code: "NOT_FOUND", statusCode: 404 });
});

test("payment status service returns an owner-scoped safe projection", async () => {
  let owner;
  const service = createPaymentStatusService({ async findTransactionForUser(userId, requestId) {
    owner = [userId, requestId];
    return { id: 4, request_id: requestId, gateway: "PREMIUM_PG_3", amount_paise: "1050", currency: "INR", status: "PENDING", initiation_status_code: "TXN", settlement_status: "UNCONFIRMED", intended_settlement_mode: "T_PLUS_1", created_at: "created", updated_at: "updated", gateway_response: { secret: "never expose" }, customer_email: "private@example.com" };
  } });
  const result = await service.getStatus("52", "request-123");
  assert.deepEqual(owner, ["52", "request-123"]);
  assert.equal(result.amount, "10.50");
  assert.equal("gateway_response" in result, false);
  assert.equal("customer_email" in result, false);
});

test("customer return or browser redirect does not change server payment status", async () => {
  let serverStatus = "PENDING";
  const service = createPaymentStatusService({ async findTransactionForUser() { return { id: 5, request_id: "request-123", gateway: "PREMIUM_PG_3", amount_paise: "500", currency: "INR", status: serverStatus, initiation_status_code: "TXN", settlement_status: "UNCONFIRMED", intended_settlement_mode: "T_PLUS_1", created_at: "created", updated_at: "updated" }; } });
  // Browser return parameters are not accepted by this read-only status contract.
  assert.equal((await service.getStatus("52", "request-123")).status, "PENDING");
  assert.equal(serverStatus, "PENDING");
});

test("reconciliation boundary only lists candidates and validates limits", async () => {
  let args;
  let attempt;
  const service = createReconciliationService({
    async findReconciliationCandidates(value) { args = value; return [{ request_id: "r1", status: "PENDING" }]; },
    async beginReconciliationAttempt(value) { attempt = value; return { id: 1, ...value, status: "STARTED" }; },
    async finishReconciliationAttempt(value) { attempt = value; return { id: value.attemptId, status: value.status }; },
  });
  assert.deepEqual(await service.listCandidates({ olderThanMinutes: 20, limit: 5 }), [{ request_id: "r1", status: "PENDING" }]);
  assert.deepEqual(args, { olderThanMinutes: 20, limit: 5 });
  assert.deepEqual(await service.beginAttempt({ requestId: "request-123", capability: "PREMIUM_PG_3_PAYIN_STATUS" }), { id: 1, requestId: "request-123", capability: "PREMIUM_PG_3_PAYIN_STATUS", status: "STARTED" });
  assert.deepEqual(await service.finishAttempt({ attemptId: 1, status: "UNRESOLVED" }), { id: 1, status: "UNRESOLVED" });
  await assert.rejects(service.listCandidates({ limit: 1000 }), { code: "VALIDATION_ERROR" });
  await assert.rejects(service.finishAttempt({ attemptId: 1, status: "SUCCESS" }), { code: "VALIDATION_ERROR" });
});
