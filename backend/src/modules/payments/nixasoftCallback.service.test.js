import test from "node:test";
import assert from "node:assert/strict";
import { createNixasoftCallbackService } from "./nixasoftCallback.service.js";

const event = { status: "SUCCESS", requestId: "request-12345678", orderId: "provider-order-1", amount: "108.00", utr: "utr-1", mode: "DEBIT_CARD", bankName: "Example Bank", description: "Paid" };
const transaction = { id: "7", request_id: event.requestId, gateway_code: "SILVER_PG_5", provider_order_id: event.orderId, payable_amount_paise: "10800", status: "PENDING" };

function repository(settlementResult = { duplicate: false, status: "SUCCESS", settled: true, credited: true }) {
  const calls = [];
  const settlementCalls = [];
  return {
    calls,
    settlementCalls,
    async findAddMoneyCallbackContext(requestId) { assert.equal(requestId, event.requestId); return transaction; },
    async recordAddMoneyCallbackEvent(input) { calls.push(input); return { duplicate: false }; },
    async processAddMoneyCallbackAtomically(input) { settlementCalls.push(input); return settlementResult; },
  };
}

test("callback auth fails closed and durably records rejected event using stored gateway", async () => {
  const repo = repository();
  const service = createNixasoftCallbackService({ repository: repo });
  await assert.rejects(service.receive(event), { code: "PAYMENT_CALLBACK_AUTH_UNAVAILABLE" });
  assert.equal(repo.calls.length, 1);
  assert.equal(repo.calls[0].gatewayCode, "SILVER_PG_5");
  assert.equal(repo.calls[0].authenticationVerified, false);
  assert.equal(repo.calls[0].processingStatus, "REJECTED_AUTH");
  assert.equal(repo.settlementCalls.length, 0);
});

test("authenticated SUCCESS settles only after order and payable amount match stored snapshot", async () => {
  const repo = repository();
  const service = createNixasoftCallbackService({ repository: repo, authenticateCallback: async () => true });
  const result = await service.receive(event);
  assert.deepEqual(result, { accepted: true, duplicate: false, status: "SUCCESS", settled: true, credited: true });
  assert.equal(repo.calls.length, 0);
  assert.equal(repo.settlementCalls.length, 1);
  const input = repo.settlementCalls[0];
  assert.equal(input.requestId, event.requestId);
  assert.equal(input.gatewayCode, transaction.gateway_code);
  assert.equal(input.orderId, event.orderId);
  assert.equal(input.amountPaise, "10800");
  assert.equal(input.status, "SUCCESS");
  assert.equal(input.authenticationVerified, true);
  assert.equal(input.utr, "utr-1");
  assert.equal(input.paymentMethod, "DEBIT_CARD");
});

test("duplicate authenticated callback propagates duplicate settlement without re-credit", async () => {
  const repo = repository({ duplicate: true, status: "SUCCESS", settled: true, credited: false });
  const service = createNixasoftCallbackService({ repository: repo, authenticateCallback: async () => true });
  const result = await service.receive(event);
  assert.equal(result.duplicate, true);
  assert.equal(result.credited, false);
  assert.equal(repo.settlementCalls.length, 1);
});

test("PENDING and FAILED callbacks reach state handling but are never credited", async () => {
  for (const status of ["PENDING", "FAILED"]) {
    const repo = repository({ duplicate: false, status, settled: false, credited: false });
    const service = createNixasoftCallbackService({ repository: repo, authenticateCallback: async () => true });
    const result = await service.receive({ ...event, status });
    assert.equal(result.credited, false);
    assert.equal(repo.settlementCalls[0].status, status);
  }
});

test("callback order or amount mismatch is rejected and never queued for settlement", async () => {
  const repo = repository();
  const service = createNixasoftCallbackService({ repository: repo, authenticateCallback: async () => true });
  await assert.rejects(service.receive({ ...event, amount: "107.99" }), { code: "PAYMENT_CALLBACK_MISMATCH" });
  await assert.rejects(service.receive({ ...event, orderId: "other-order" }), { code: "PAYMENT_CALLBACK_MISMATCH" });
  assert.equal(repo.settlementCalls.length, 0);
  assert.equal(repo.calls[0].processingStatus, "REJECTED_PAYLOAD");
});

test("missing settlement implementation fails closed after authentication", async () => {
  const repo = repository();
  delete repo.processAddMoneyCallbackAtomically;
  const service = createNixasoftCallbackService({ repository: repo, authenticateCallback: async () => true });
  await assert.rejects(service.receive(event), { code: "PAYMENT_CAPABILITY_UNAVAILABLE", message: "Add Money settlement is not configured" });
});

test("unknown callback statuses and malformed identifiers are rejected before authentication", async () => {
  const repo = repository();
  const service = createNixasoftCallbackService({ repository: repo, authenticateCallback: async () => true });
  await assert.rejects(service.receive({ ...event, status: "COMPLETED" }), { code: "PAYMENT_CALLBACK_INVALID" });
  await assert.rejects(service.receive({ ...event, requestId: "short" }), { code: "PAYMENT_CALLBACK_INVALID" });
  await assert.rejects(service.receive({ ...event, amount: "0.00" }), { code: "VALIDATION_ERROR" });
  assert.equal(repo.calls.length, 0);
  assert.equal(repo.settlementCalls.length, 0);
});
