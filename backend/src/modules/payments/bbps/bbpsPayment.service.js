import { createHash, randomUUID } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { buildBillPaymentRequest } from "./inspay.client.js";
import { bindBbpsCard } from "./bbps.service.js";
import { quoteBbpsAmount } from "./bbpsPricing.js";
import { readBbpsPaymentPolicy } from "./bbpsPaymentPolicy.js";
import { projectBbpsOrder } from "./bbpsOrders.repository.js";
import { formatPaise, parsePaise } from "../money.js";
import {
  assertIdempotencyPayloadMatches,
  hashIdempotencyPayload,
  validateIdempotencyKey,
} from "../paymentIdempotency.js";

const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9-]{36}$/i.test(value) &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    value,
  );
const invalid = () =>
  new ApiError(400, "Invalid BBPS payment details", [], "BBPS_INPUT_INVALID");
const expired = () =>
  new ApiError(
    409,
    "Bill enquiry expired or changed. Fetch the bill again.",
    [],
    "BBPS_ENQUIRY_EXPIRED",
  );
const notFound = () =>
  new ApiError(404, "BBPS order not found", [], "NOT_FOUND");

export function createBbpsPaymentService({
  repository,
  client,
  catalogue,
  getRedisClient,
  keyPrefix,
  env = process.env,
  now = Date.now,
  requestId = randomUUID,
  readPolicy = readBbpsPaymentPolicy,
}) {
  // All triggers share one atomic, amount-bound claim. Acknowledge a notification
  // after the DB check, before provider I/O, regardless of whether a row matched.
  async function reconcileReference(orderId, amountPaise, acknowledge) {
    if (env.BBPS_STATUS_ENABLED !== "true") return acknowledge?.();
    const claimed = await repository.claimStatus(orderId, amountPaise);
    acknowledge?.();
    if (!claimed) return;
    try {
      const outcome = await client.getOrderStatus({
        orderid: orderId,
        amountPaise,
      });
      if (outcome.status === "SUCCESS")
        return await repository.settleSuccess(orderId, outcome);
      // FAILED is an independently verified terminal result from Inspay.
      // Refunds still require explicit admin approval of the original debit.
      if (outcome.status === "FAILED")
        return await repository.settleFailure(orderId, outcome);
    } catch {
      // The worker can reclaim the pending order. Never retry bill_pay or refund.
    }
  }

  async function reconcile(row) {
    if (row.status !== "PENDING") return row;
    return (
      (await reconcileReference(row.request_id, BigInt(row.bill_paise))) ?? row
    );
  }

  async function pay(userId, body, idempotencyKey) {
    validateIdempotencyKey(idempotencyKey);
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some(
        (k) => !["enquiryId", "opcode", "mobile", "card", "pan", "amount", "expectedCustomerPayable"].includes(k),
      ) ||
      !uuid(body.enquiryId) ||
      typeof body.opcode !== "string" ||
      !/^[A-Za-z0-9_.:-]{1,128}$/.test(body.opcode) ||
      typeof body.mobile !== "string" ||
      !/^\d{10}$/.test(body.mobile) ||
      typeof body.card !== "string" ||
      !/^\d{4}$/.test(body.card) ||
      (body.pan !== undefined &&
        (typeof body.pan !== "string" ||
          !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(body.pan)))
    )
      throw invalid();
    const secret = env.BBPS_FETCH_BINDING_SECRET;
    if (typeof secret !== "string" || !/^[a-fA-F0-9]{64}$/.test(secret))
      throw new ApiError(
        503,
        "BBPS is unavailable",
        [],
        "BBPS_PAYMENT_DISABLED",
      );
    const binding = bindBbpsCard(secret, userId, body);
    // Legacy clients may recover an old receipt but cannot create another debit without a reviewed amount.
    const legacy = body.amount === undefined && body.expectedCustomerPayable === undefined;
    let amount, expectedPayable;
    if (!legacy) {
      try {
        amount = formatPaise(parsePaise(body.amount));
        expectedPayable = formatPaise(parsePaise(body.expectedCustomerPayable));
      } catch {
        throw invalid();
      }
    }
    const payloadHash = hashIdempotencyPayload({
      enquiryId: body.enquiryId,
      binding,
      ...(legacy ? {} : { amount, expectedPayable }),
    });
    // A duplicate can recover the stored receipt even if Redis lost the quote,
    // payment is currently disabled, or the enquiry has expired.
    const old = await repository.findReplay(
      userId,
      idempotencyKey,
      body.enquiryId,
    );
    if (old) {
      assertIdempotencyPayloadMatches(old, payloadHash);
      return projectBbpsOrder(old);
    }

    if (legacy) throw invalid();
    const policy = readPolicy(env);
    let snapshot;
    try {
      const redis = await getRedisClient();
      snapshot = JSON.parse(
        await redis.get(
          `${keyPrefix}:bbps:enquiry:${userId}:${body.enquiryId}`,
        ),
      );
    } catch {
      throw expired();
    }
    if (
      !snapshot ||
      snapshot.ownerId !== String(userId) ||
      snapshot.opcode !== body.opcode ||
      snapshot.binding !== binding ||
      !snapshot.pricing || !snapshot.outstandingPaise ||
      !Number.isFinite(snapshot.fetchedAt)
    )
      throw expired();
    const validUntil = Math.min(
      Date.parse(snapshot.expiresAt),
      snapshot.fetchedAt + policy.fetchSeconds * 1000,
    );
    if (!Number.isFinite(validUntil) || now() >= validUntil) throw expired();
    const quote = quoteBbpsAmount(snapshot, amount, policy);
    if (formatPaise(quote.customerPayablePaise) !== expectedPayable)
      throw new ApiError(409, "Pricing changed. Review the payment amount again.", [], "BBPS_QUOTE_CHANGED");
    snapshot = { ...snapshot, quote };
    const amountPaise = BigInt(quote.billPaise);
    // Validate all payment fields (including PAN at 50k) before checking or moving money.
    const orderId = requestId();
    const payload = buildBillPaymentRequest({
      opcode: body.opcode,
      mobile: body.mobile,
      card: body.card,
      pan: body.pan,
      orderid: orderId,
      amount: formatPaise(amountPaise),
      fetch_id: snapshot.fetchId,
    });
    await catalogue.requireOperator(body.opcode);
    if (
      (await repository.availableWallet(userId)) <
      BigInt(snapshot.quote.customerPayablePaise)
    ) {
      // Another request may have committed the same debit between our first
      // replay lookup and this balance read. Recover that order instead of
      // misreporting insufficient funds for an already accepted payment.
      const concurrent = await repository.findReplay(userId, idempotencyKey, body.enquiryId);
      if (concurrent) {
        assertIdempotencyPayloadMatches(concurrent, payloadHash);
        return projectBbpsOrder(concurrent);
      }
      throw new ApiError(
        409,
        "Insufficient available main wallet balance",
        [],
        "BBPS_INSUFFICIENT_WALLET",
      );
    }

    const claim = await repository.reserve({
      userId,
      idempotencyKey,
      payloadHash,
      enquiryId: body.enquiryId,
      requestId: orderId,
      snapshot,
      validUntil,
      fetchHash: createHash("sha256")
        .update(String(snapshot.fetchId))
        .digest("hex"),
    });
    if (!claim.created) return projectBbpsOrder(claim.order);
    // The creator is the sole dispatcher, and only after the committed debit.
    // A lost response or crash between commit and HTTP is ambiguous. The new
    // order remains PENDING and is never dispatched again automatically.
    try {
      await client.submitBillPayment(payload);
    } catch {
      /* reconciliation only */
    }
    try {
      const reconciled = await reconcile(claim.order);
      // A concurrent worker may have settled the order while our claim was
      // unavailable. Prefer the durable receipt over the stale reservation.
      if (reconciled.status !== "PENDING") return projectBbpsOrder(reconciled);
      return projectBbpsOrder((await repository.getOrder(userId, orderId)) ?? reconciled);
    } catch {
      return projectBbpsOrder(claim.order);
    }
  }

  async function readOrder(userId, orderId, { refresh = false } = {}) {
    if (!uuid(orderId)) throw invalid();
    const order = await repository.getOrder(userId, orderId);
    if (!order) throw notFound();
    if (!refresh) return projectBbpsOrder(order);
    await reconcile(order);
    return projectBbpsOrder(await repository.getOrder(userId, orderId));
  }

  async function refreshAdminOrder(orderId) {
    if (!uuid(orderId)) throw invalid();
    const order = await repository.getAdminOrder(orderId);
    if (!order) throw notFound();
    await reconcile(order);
    return projectBbpsOrder(await repository.getAdminOrder(orderId));
  }

  async function refundAdminOrder(adminId, orderId) {
    if (!uuid(orderId)) throw invalid();
    return projectBbpsOrder(await repository.refundFailed(orderId, adminId));
  }

  return Object.freeze({ pay, readOrder, reconcile, reconcileReference, refreshAdminOrder, refundAdminOrder });
}
