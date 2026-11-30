import { createHash } from "node:crypto";
import ApiError from "../../utils/ApiError.js";
import { parsePaise } from "./money.js";
import { unavailable } from "./payment.errors.js";

const STATUSES = new Set(["SUCCESS", "FAILED", "PENDING"]);
const SAFE_FIELDS = ["status", "requestId", "orderId", "amount", "utr", "mode", "bankName", "description"];

function createNixasoftCallbackService({ repository, authenticateCallback = null }) {
  async function receive(event, context = {}) {
    validateEvent(event);
    const safePayload = Object.fromEntries(SAFE_FIELDS.filter((key) => event[key] !== undefined).map((key) => [key, event[key]]));
    const transaction = await repository.findAddMoneyCallbackContext(event.requestId);
    if (!transaction) throw new ApiError(404, "Payment transaction not found", [], "PAYMENT_CALLBACK_UNMATCHED");

    // The callback's type field is not a trustworthy gateway identifier. Resolve
    // the gateway from the immutable transaction created at initiation.
    const authenticated = typeof authenticateCallback === "function"
      ? await authenticateCallback({ event: safePayload, transaction, peerIp: context?.peerIp ?? null }) === true
      : false;

    const amountPaise = parsePaise(String(event.amount)).toString();
    const matches = event.orderId === transaction.provider_order_id && amountPaise === String(transaction.payable_amount_paise);
    const fingerprint = createHash("sha256").update(JSON.stringify({ payload: safePayload, authenticationVerified: authenticated })).digest("hex");

    // Rejected callbacks are recorded directly. Accepted callbacks must be recorded
    // inside the settlement transaction, otherwise they would collide with their own
    // event fingerprint before any balance change is committed.
    if (!authenticated) {
      await repository.recordAddMoneyCallbackEvent({
        transactionId: transaction.id, gatewayCode: transaction.gateway_code, requestId: event.requestId,
        orderId: event.orderId, fingerprint, payload: safePayload, authenticationVerified: false, processingStatus: "REJECTED_AUTH",
      });
      throw new ApiError(503, "NixaSoft callback authentication is not configured or did not validate", [], "PAYMENT_CALLBACK_AUTH_UNAVAILABLE");
    }
    if (!matches) {
      await repository.recordAddMoneyCallbackEvent({
        transactionId: transaction.id, gatewayCode: transaction.gateway_code, requestId: event.requestId,
        orderId: event.orderId, fingerprint, payload: safePayload, authenticationVerified: true, processingStatus: "REJECTED_PAYLOAD",
      });
      throw new ApiError(409, "Callback does not match the stored order or payable amount", [], "PAYMENT_CALLBACK_MISMATCH");
    }
    if (typeof repository.processAddMoneyCallbackAtomically !== "function") throw unavailable("Add Money settlement is not configured", "PAYMENT_SETTLEMENT_UNAVAILABLE");
    const result = await repository.processAddMoneyCallbackAtomically({
      requestId: event.requestId, gatewayCode: transaction.gateway_code, orderId: event.orderId,
      amountPaise, status: event.status, authenticationVerified: true, fingerprint, payload: safePayload,
      utr: event.utr || null, paymentMethod: event.mode || null,
    });
    return { accepted: true, duplicate: Boolean(result.duplicate), status: result.status, settled: Boolean(result.settled), credited: Boolean(result.credited) };
  }
  return Object.freeze({ receive });
}

function validateEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) throw new ApiError(400, "Invalid payment callback", [], "PAYMENT_CALLBACK_INVALID");
  if (!STATUSES.has(event.status) || typeof event.requestId !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(event.requestId)
    || typeof event.orderId !== "string" || !event.orderId.trim() || event.orderId.length > 255) {
    throw new ApiError(400, "Invalid payment callback", [], "PAYMENT_CALLBACK_INVALID");
  }
  if ((typeof event.amount !== "string" && typeof event.amount !== "number") || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(String(event.amount))) {
    throw new ApiError(400, "Invalid payment callback amount", [], "PAYMENT_CALLBACK_INVALID");
  }
  parsePaise(String(event.amount));
  for (const field of ["utr", "mode", "bankName", "description"]) {
    if (event[field] !== undefined && (typeof event[field] !== "string" || event[field].length > 500)) throw new ApiError(400, "Invalid payment callback", [], "PAYMENT_CALLBACK_INVALID");
  }
}

export { createNixasoftCallbackService, validateEvent };
