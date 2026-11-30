import { randomUUID } from "node:crypto";
import ApiError from "../../utils/ApiError.js";
import { isValidEmail, isValidMobile, normalizeEmail, normalizeMobile } from "../../utils/validationHelper.js";
import { invalid, unavailable } from "./payment.errors.js";
import { assertIdempotencyPayloadMatches, hashIdempotencyPayload, validateIdempotencyKey } from "./paymentIdempotency.js";

const SERVICE_CODE = "ADD_MONEY";

function createSchemeManagedAddMoneyService({ repository, calculationService, providerResolver, now = () => new Date(), requestId = randomUUID }) {
  async function initiate({ actorId, customer, amount, redirectUrl, gatewayCode, idempotencyKey }) {
    if (!actorId) throw invalid("Authentication required", "UNAUTHORIZED");
    validateIdempotencyKey(idempotencyKey);
    if (!customer || typeof customer.name !== "string" || !customer.name.trim() || customer.name.trim().length > 100 || !isValidMobile(customer.phone) || !isValidEmail(customer.email)) throw invalid("Valid customer name, phone, and email are required");
    const normalizedCustomer = { name: customer.name.trim(), phone: normalizeMobile(customer.phone), email: normalizeEmail(customer.email) };
    const payloadHash = hashIdempotencyPayload({ operation: SERVICE_CODE, customer: normalizedCustomer, requestedAmount: amount, gatewayCode: gatewayCode ?? null, currency: "INR" });
    const existing = await repository.findIdempotentAddMoney({ userId: actorId, idempotencyKey });
    if (existing) {
      assertIdempotencyPayloadMatches(existing, payloadHash);
      return response(existing, true);
    }
    let redirect;
    try { redirect = new URL(redirectUrl); } catch { throw new ApiError(503, "Payment return URL is not configured", [], "PAYMENT_CONFIGURATION_ERROR"); }
    if (redirect.protocol !== "https:") throw new ApiError(503, "Payment return URL is not configured", [], "PAYMENT_CONFIGURATION_ERROR");

    const calculation = await calculationService.calculate({ customerId: actorId, serviceCode: SERVICE_CODE, requestedAmount: amount, context: gatewayCode ? { gatewayCode } : {} });
    const selected = calculation.selectedGateway;
    if (!selected || typeof selected.code !== "string" || selected.operationallyAvailable !== true) throw unavailable("The selected payment gateway is not operationally available");
    const provider = providerResolver(selected.code);
    if (!provider || typeof provider.initiate !== "function") throw unavailable("Selected payment gateway is not available");
    if (typeof provider.assertReady === "function") await provider.assertReady();

    const requestedPaise = toPaise(calculation.requestedAmount);
    const payablePaise = toPaise(calculation.totalCustomerPayable);
    const walletCreditPaise = toPaise(calculation.netMainWalletCredit);
    const cashbackPaise = toPaise(calculation.cashback.amount);
    const tx = {
      request_id: requestId(), user_id: String(actorId), idempotency_key: idempotencyKey, idempotency_payload_hash: payloadHash,
      scheme_id: calculation.scheme.id, scheme_version_id: calculation.schemeVersion.id, gateway_code: selected.code,
      requested_amount_paise: requestedPaise, payable_amount_paise: payablePaise, wallet_credit_paise: walletCreditPaise,
      cashback_paise: cashbackPaise, reward_points: calculation.rewardPoints, currency: calculation.currency,
      status: "INITIATED", provider_request_id: null, provider_order_id: null, gateway_order_id: null, payment_link: null,
      charge_snapshot: { charges: calculation.charges, taxes: calculation.taxes, totalCharges: calculation.totalCharges, totalTaxes: calculation.totalTaxes },
      calculation_snapshot: calculation, provider_response: null, reconciliation_required: false, initiated_at: now(),
    };
    const created = await repository.persistAddMoneyInitiation(tx);
    if (!created || typeof created.created !== "boolean" || !created.transaction) throw unavailable("Payment repository did not confirm the idempotent create result");
    if (!created.created) {
      assertIdempotencyPayloadMatches(created.transaction, payloadHash);
      return response(created.transaction, true);
    }

    let providerResult;
    try {
      providerResult = await provider.initiate({ customer_name: normalizedCustomer.name, customer_phone: normalizedCustomer.phone,
        customer_email: normalizedCustomer.email, amount: calculation.totalCustomerPayable, redirect_url: redirect.toString(), requestId: tx.request_id });
    } catch (error) {
      const rejected = error?.initiationStatusCode === "TXF";
      await repository.updateAddMoneyInitiation(tx.request_id, { status: rejected ? "FAILED" : "INITIATED", failure_reason: rejected ? "PROVIDER_REJECTED" : null, reconciliation_required: !rejected });
      if (rejected) throw new ApiError(502, "Payment initiation was rejected by the provider", [], "PROVIDER_REJECTED");
      throw unavailable("Provider initiation outcome is uncertain; reconciliation is required");
    }
    const updated = await repository.updateAddMoneyInitiation(tx.request_id, {
      status: "PENDING", provider_request_id: providerResult.providerRequestId || tx.request_id,
      provider_order_id: providerResult.orderId, gateway_order_id: providerResult.gatewayOrderId,
      payment_link: providerResult.paymentUrl, provider_response: { statuscode: "TXN" }, pending_at: now(),
    });
    return response(updated, false);
  }
  return Object.freeze({ initiate });
}

function toPaise(value) {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,9})\.\d{2}$/.test(value)) throw unavailable("Scheme Manager returned an invalid monetary amount");
  const [rupees, paise] = value.split(".");
  return (BigInt(rupees) * 100n + BigInt(paise)).toString();
}
function response(tx, replayed) {
  return { transactionId: String(tx.id), request_id: tx.request_id, gateway: tx.gateway_code,
    order_id: tx.gateway_order_id || null, initiation_status_code: tx.status === "PENDING" ? "TXN" : tx.status,
    payment_url: tx.status === "PENDING" ? tx.payment_link : null,
    amount: fromPaise(tx.payable_amount_paise), requestedAmount: fromPaise(tx.requested_amount_paise),
    walletCredit: fromPaise(tx.wallet_credit_paise), cashback: fromPaise(tx.cashback_paise), rewardPoints: String(tx.reward_points),
    status: tx.status, reconciliation_required: Boolean(tx.reconciliation_required), replayed };
}
function fromPaise(value) { const n = BigInt(value || 0); return `${n / 100n}.${String(n % 100n).padStart(2, "0")}`; }
export { SERVICE_CODE, createSchemeManagedAddMoneyService };
