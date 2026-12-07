import { createHash, timingSafeEqual } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { createValidation, STATUSES } from "../shared/nixaPayin.client.js";

// PayTeam's proposed transport contract: configure only after NIXA confirms
// that it can send this bearer credential on the server-to-server callback.
// Never use an API token, browser redirect, IP alone, or an unsigned body as proof.
export function pg1CallbackAuthReady(env = process.env) {
  return env.NIXASOFT_SILVER_PG_1_CALLBACK_AUTH_CONFIRMED === "true" &&
    typeof env.NIXASOFT_SILVER_PG_1_CALLBACK_SECRET === "string" &&
    /^[A-Za-z0-9_-]{32,128}$/.test(env.NIXASOFT_SILVER_PG_1_CALLBACK_SECRET);
}
export function authenticatePg1Callback(header, env = process.env) {
  if (!pg1CallbackAuthReady(env)) throw new ApiError(503, "Callback unavailable");
  if (typeof header !== "string" || header.length > 140) throw new ApiError(401, "Callback authentication failed");
  const hash = value => createHash("sha256").update(value).digest();
  if (!timingSafeEqual(hash(header), hash("Bearer " + env.NIXASOFT_SILVER_PG_1_CALLBACK_SECRET))) {
    throw new ApiError(401, "Callback authentication failed");
  }
}
const invalid = () => new ApiError(400, "Invalid payment callback", [], "PG1_INVALID_CALLBACK");
const v = createValidation(invalid);
const networks = new Set(["VISA","MASTERCARD","RUPAY"]);
const subtypes = new Set(["consumer","business","commercial"]);
export function callbackOperator(body, corporateSubtypes) {
  if (body.paymentMode === "UPI" && body.network === null && body.subtype === null) return "UPI";
  if (body.paymentMode !== "CARD" || !networks.has(body.network)) return null;
  if (body.subtype === "consumer") return body.network;
  if (corporateSubtypes.includes(body.subtype)) return "CORPORATE";
  // Optional subtype is not proof of a consumer card; never guess.
  return null;
}
export function parsePg1Callback(input) {
  const body = v.record(input, "INVALID_CALLBACK");
  if (!STATUSES.has(body.status)) throw invalid();
  const reference = v.requestReference(body.requestId);
  if (reference.length > 64) throw invalid();
  // Only retain documented enums, references, and financial evidence.
  // In particular do not persist name, email, mobile, card last4, or raw body.
  const enumValue = (value, allowed) => value == null || value === "" ? null : allowed.has(value) ? value : "UNKNOWN";
  const amount = v.money(body.amount, {allowNumber:true});
  const charges = body.charges == null ? null : v.money(body.charges,{allowZero:true,allowNumber:true});
  const settlementAmount = body.settlement_amount == null ? null : v.money(body.settlement_amount,{allowZero:true,allowNumber:true});
  return {requestId:reference,orderId:v.text(body.orderId,255,"INVALID_CALLBACK"),status:body.status,
    amount,charges,settlementAmount,utr:v.optionalText(body.utr),
    paymentMode:enumValue(body.payment_mode,new Set(["UPI","CARD","NETBANKING"])),
    network:enumValue(body.network,networks),subtype:enumValue(body.subtype,subtypes)};
}
export async function recordPg1Callback(db, payload) {
  // Called only after authentication. Match the stored order, never a user ID
  // supplied by the callback. The append-only unique fingerprint deduplicates.
  const [rows] = await db.execute(`SELECT CAST(id AS CHAR) AS id, provider_order_id,
    CAST(payable_amount_paise AS CHAR) AS payable FROM payment_transactions
    WHERE gateway_code='SILVER_PG_1' AND request_id=? LIMIT 2`,[payload.requestId]);
  const row = rows.length === 1 ? rows[0] : null;
  const amountPaise = BigInt(payload.amount.replace(".","")).toString();
  if (!row || row.provider_order_id !== payload.orderId || row.payable !== amountPaise) {
    throw new ApiError(409,"Callback does not match a stored order",[],"PG1_CALLBACK_UNMATCHED");
  }
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  try {
    await db.execute(`INSERT INTO payment_callback_events
      (payment_id,gateway_code,event_fingerprint,authentication_verified,processing_status,provider_request_id,provider_order_id,payload)
      VALUES (?,'SILVER_PG_1',?,1,'RECEIVED',?,?,?)`,
      [row.id,fingerprint,payload.requestId,payload.orderId,JSON.stringify(payload)]);
  } catch (error) {
    if (error?.code !== "ER_DUP_ENTRY") throw error;
  }
}
// Read only authenticated, matched SUCCESS callbacks. Compare independent status
// evidence and reject conflicting classifications instead of selecting the latest.
export async function verifiedPg1CallbackOperator(connection, row, evidence, snapshot) {
  const [events] = await connection.execute(`SELECT payload FROM payment_callback_events
    WHERE payment_id=? AND gateway_code='SILVER_PG_1' AND provider_request_id=? AND provider_order_id=?
      AND authentication_verified=1 AND processing_status='RECEIVED'
      AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.status'))='SUCCESS'
    ORDER BY id LIMIT 101 FOR SHARE`,[row.id,row.request_id,evidence.orderId]);
  if (!events.length || events.length > 100 || !Array.isArray(snapshot.corporateSubtypes)) return null;
  if (evidence.status !== "SUCCESS" || typeof evidence.charges !== "string" || typeof evidence.settlementAmount !== "string") return null;
  const paise = value => BigInt(value.replace(".",""));
  if (paise(evidence.charges) + paise(evidence.settlementAmount) !== paise(evidence.amount)) return null;
  const candidates = new Set();
  for (const event of events) {
    const p = typeof event.payload === "string" ? JSON.parse(event.payload) : event.payload;
    if (p.requestId !== evidence.requestId || p.orderId !== evidence.orderId || p.amount !== evidence.amount ||
        p.charges === null || p.settlementAmount === null ||
        p.charges !== evidence.charges || p.settlementAmount !== evidence.settlementAmount ||
        (p.utr && evidence.utr && p.utr !== evidence.utr)) return null;
    const operator = callbackOperator(p,snapshot.corporateSubtypes);
    if (!operator) return null;
    // Explicit contradictions in the independent status response fail closed.
    if ((evidence.paymentMode === "UPI" && operator !== "UPI") ||
        (["CARD","CREDIT_CARD","DEBIT_CARD"].includes(evidence.paymentMode) && operator === "UPI") ||
        (networks.has(evidence.paymentMode) && p.network !== evidence.paymentMode) ||
        evidence.paymentMode === "NETBANKING") return null;
    candidates.add(operator);
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}
