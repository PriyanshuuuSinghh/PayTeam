import ApiError from "../../../utils/ApiError.js";
import { createValidation, STATUSES } from "../shared/nixaPayin.client.js";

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
// The API-token-authenticated Check Status response is authoritative. A
// callback is never sufficient to identify the card or authorize money writes.
export function verifiedPg1StatusOperator(evidence, snapshot) {
  if (evidence.status !== "SUCCESS" || !Array.isArray(snapshot.corporateSubtypes)) return null;
  if (typeof evidence.charges !== "string" || typeof evidence.settlementAmount !== "string") return null;
  const paise = value => BigInt(value.replace(".",""));
  if (paise(evidence.charges) + paise(evidence.settlementAmount) !== paise(evidence.amount)) return null;
  const mode = evidence.paymentMode;
  const fields = evidence.methodDetails;
  // A verified UPI mode is sufficient. For cards require network AND subtype
  // from the trusted lookup itself, not from an unsigned callback.
  if (mode === "UPI" && (!fields || (fields.paymentMode === "UPI" && fields.network === null && fields.subtype === null))) return "UPI";
  if (!fields) return null;
  if (mode === "NETBANKING" || mode === "UPI" && fields.paymentMode !== "UPI" ||
      ["CARD","CREDIT_CARD","DEBIT_CARD"].includes(mode) && fields.paymentMode !== "CARD" ||
      networks.has(mode) && fields.network !== mode) return null;
  return callbackOperator(fields,snapshot.corporateSubtypes);
}
