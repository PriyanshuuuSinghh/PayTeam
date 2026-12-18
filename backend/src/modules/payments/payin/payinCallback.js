import { createHash } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { createValidation, STATUSES } from "./nixaPayin.client.js";

const invalid = () =>
  new ApiError(400, "Invalid payment callback", [], "PAYIN_INVALID_CALLBACK");
const v = createValidation(invalid);
const networks = new Set(["VISA", "MASTERCARD", "RUPAY"]);
const subtypes = new Set(["consumer", "business", "commercial"]);
const products = Object.freeze({
  nixasilver1: "SILVER_PG_1",
  nixasilver3: "SILVER_PG_3",
  nixasilver5: "SILVER_PG_5",
});
const modes = new Map([
  ["UPI", "UPI"], ["CARD", "CARD"],
  ["credit_card", "CARD"], ["debit_card", "CARD"],
  ["CREDIT_CARD", "CARD"], ["DEBIT_CARD", "CARD"],
  ["NETBANKING", "NETBANKING"], ["net_banking", "NETBANKING"],
]);
export function normalizeInstrumentMode(value) {
  if (value == null || value === "") return null;
  return modes.get(value) ?? "UNKNOWN";
}
export function callbackOperator(body, corporateSubtypes) {
  const mode = normalizeInstrumentMode(body.paymentMode);
  if (
    mode === "UPI" &&
    body.network === null &&
    body.subtype === null
  )
    return "UPI";
  if (mode !== "CARD" || !networks.has(body.network)) return null;
  if (body.subtype === "consumer") return body.network;
  if (corporateSubtypes.includes(body.subtype)) return "CORPORATE";
  // Optional subtype is not proof of a consumer card; never guess.
  return null;
}
export function parsePayinCallback(input) {
  const body = v.record(input, "INVALID_CALLBACK");
  if (!STATUSES.has(body.status)) throw invalid();
  const reference = v.requestReference(body.requestId);
  if (reference.length > 64) throw invalid();
  // Only retain documented enums, references, and financial evidence.
  // In particular do not persist name, email, mobile, card last4, or raw body.
  const enumValue = (value, allowed) =>
    value == null || value === ""
      ? null
      : allowed.has(value)
        ? value
        : "UNKNOWN";
  const amount = v.money(body.amount, { allowNumber: true });
  const charges =
    body.charges == null
      ? null
      : v.money(body.charges, { allowZero: true, allowNumber: true });
  const settlementAmount =
    body.settlement_amount == null
      ? null
      : v.money(body.settlement_amount, { allowZero: true, allowNumber: true });
  return {
    requestId: reference,
    orderId: v.text(body.orderId, 255, "INVALID_CALLBACK"),
    status: body.status,
    amount,
    charges,
    settlementAmount,
    utr: v.optionalText(body.utr),
    paymentMode: normalizeInstrumentMode(body.payment_mode),
    productName: enumValue(body.product_name, new Set(Object.keys(products))),
    network: enumValue(body.network, networks),
    subtype: enumValue(body.subtype, subtypes),
  };
}
export async function recordPayinCallback(db, payload, legacySilver1 = false) {
  const gateway = legacySilver1 && payload.productName === null
    ? "SILVER_PG_1"
    : Object.hasOwn(products, payload.productName) ? products[payload.productName] : null;
  if (!gateway || (legacySilver1 && gateway !== "SILVER_PG_1")) throw invalid();
  // Unauthenticated notification only. Match the stored order, never a user ID
  // supplied by the callback. The append-only unique fingerprint deduplicates.
  const [rows] = await db.execute(
    `SELECT CAST(id AS CHAR) AS id, provider_order_id,
    CAST(payable_amount_paise AS CHAR) AS payable FROM payment_transactions
    WHERE gateway_code=? AND request_id=? LIMIT 2`,
    [gateway, payload.requestId],
  );
  const row = rows.length === 1 ? rows[0] : null;
  const amountPaise = BigInt(payload.amount.replace(".", "")).toString();
  if (
    !row ||
    row.provider_order_id !== payload.orderId ||
    row.payable !== amountPaise
  ) {
    throw new ApiError(
      409,
      "Callback does not match a stored order",
      [],
      "PAYIN_CALLBACK_UNMATCHED",
    );
  }
  // At most one untrusted notification per order/status. Never use its contents to settle.
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([row.id, payload.status]))
    .digest("hex");
  try {
    await db.execute(
      `INSERT INTO payment_callback_events
      (payment_id,gateway_code,event_fingerprint,authentication_verified,processing_status,provider_request_id,provider_order_id,payload)
      VALUES (?,?,?,0,'RECEIVED',?,?,?)`,
      [
        row.id,
        gateway,
        fingerprint,
        payload.requestId,
        payload.orderId,
        JSON.stringify({
          ...payload,
          // Diagnostic only; untrusted card details cannot select charges.
          operatorHint: callbackOperator(payload, ["business", "commercial"]),
        }),
      ],
    );
  } catch (error) {
    if (error?.code !== "ER_DUP_ENTRY") throw error;
  }
}
// The API-token-authenticated Check Status response is authoritative. A
// callback is never sufficient to identify the card or authorize money writes.
export function verifiedStatusOperator(evidence, snapshot) {
  if (
    evidence.status !== "SUCCESS" ||
    !Array.isArray(snapshot.corporateSubtypes)
  )
    return null;
  if (
    typeof evidence.charges !== "string" ||
    typeof evidence.settlementAmount !== "string"
  )
    return null;
  // Revalidate canonical financial evidence before choosing any price.
  try {
    const paise = (value) => BigInt(v.money(value, { allowZero: true }).replace(".", ""));
    if (paise(evidence.charges) + paise(evidence.settlementAmount) !==
        BigInt(v.money(evidence.amount).replace(".", "")))
      return null;
  } catch {
    return null;
  }
  const mode = evidence.paymentMode;
  const normalizedMode = normalizeInstrumentMode(mode);
  const fields = evidence.methodDetails
    ? { ...evidence.methodDetails, paymentMode: normalizeInstrumentMode(evidence.methodDetails.paymentMode) }
    : null;
  // A verified UPI mode is sufficient. For cards require network AND subtype
  // from the trusted lookup itself, not from an unsigned callback.
  if (
    normalizedMode === "UPI" &&
    (!fields ||
      (fields.paymentMode === "UPI" &&
        fields.network === null &&
        fields.subtype === null))
  )
    return "UPI";
  if (!fields) return null;
  if (
    normalizedMode === "NETBANKING" ||
    (normalizedMode === "UPI" && fields.paymentMode !== "UPI") ||
    (normalizedMode === "CARD" && fields.paymentMode !== "CARD") ||
    (networks.has(mode) && (fields.paymentMode !== "CARD" || fields.network !== mode)) ||
    (normalizedMode === "UNKNOWN" && !networks.has(mode))
  )
    return null;
  return callbackOperator(fields, snapshot.corporateSubtypes);
}

export { verifiedStatusOperator as verifiedPg1StatusOperator };
