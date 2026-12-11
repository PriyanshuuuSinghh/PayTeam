import { createHash } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";

export async function recordPg1Callback(db, payload) {
  // Unauthenticated notification only. Match the stored order, never a user ID
  // supplied by the callback. The append-only unique fingerprint deduplicates.
  const [rows] = await db.execute(`SELECT CAST(id AS CHAR) AS id, provider_order_id,
    CAST(payable_amount_paise AS CHAR) AS payable FROM payment_transactions
    WHERE gateway_code='SILVER_PG_1' AND request_id=? LIMIT 2`,[payload.requestId]);
  const row = rows.length === 1 ? rows[0] : null;
  const amountPaise = BigInt(payload.amount.replace(".","")).toString();
  if (!row || row.provider_order_id !== payload.orderId || row.payable !== amountPaise) {
    throw new ApiError(409,"Callback does not match a stored order",[],"PG1_CALLBACK_UNMATCHED");
  }
  // At most one untrusted notification per order/status. Never use its contents to settle.
  const fingerprint = createHash("sha256").update(JSON.stringify([row.id,payload.status])).digest("hex");
  try {
    await db.execute(`INSERT INTO payment_callback_events
      (payment_id,gateway_code,event_fingerprint,authentication_verified,processing_status,provider_request_id,provider_order_id,payload)
      VALUES (?,'SILVER_PG_1',?,0,'RECEIVED',?,?,?)`,
      [row.id,fingerprint,payload.requestId,payload.orderId,JSON.stringify(payload)]);
  } catch (error) {
    if (error?.code !== "ER_DUP_ENTRY") throw error;
  }
}
