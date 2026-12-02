import { createHash } from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
const GATEWAY = "SILVER_PG_5";
const MAX = 18446744073709551615n;
const digest = text => createHash("sha256").update(text).digest("hex");
const unavailable = () => new ApiError(503, "Instant wallet funding is unavailable", [], "PG5_INSTANT_FUNDING_UNAVAILABLE");
const conflict = () => new ApiError(409, "Funding reference already recorded", [], "PG5_FUNDING_REFERENCE_REUSED");
function validateFundingReference(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9._:/-]{6,128}$/.test(value)) throw new ApiError(400,"A verified funding reference is required");
  return value;
}
async function availableFunding(connection, lock=false) {
  const [[row]] = await connection.execute(`SELECT CAST(available_paise AS CHAR) AS availablePaise FROM pg5_instant_funding WHERE gateway_code=?${lock?' FOR UPDATE':''}`, [GATEWAY]);
  if(!row || !/^\d+$/.test(row.availablePaise)) throw unavailable();
  return BigInt(row.availablePaise);
}
async function event(connection,{paymentId=null,kind,amount,reference,actor=null,externalReference=null}) {
  try {
    await connection.execute(`INSERT INTO pg5_funding_events (gateway_code,payment_id,event_type,amount_paise,event_key,external_reference,actor_id) VALUES (?,?,?,?,?,?,?)`,[GATEWAY,paymentId,kind,amount.toString(),digest(reference),externalReference,actor]);
  } catch(error) { if(error.code==='ER_DUP_ENTRY') throw conflict(); throw error; }
}
async function adjust(connection, delta) {
  const before=await availableFunding(connection,true), after=before+delta;
  if(after<0n || after>MAX) throw unavailable();
  const [updated] = await connection.execute('UPDATE pg5_instant_funding SET available_paise=? WHERE gateway_code=?',[after.toString(),GATEWAY]);
  if (updated.affectedRows !== 1) throw unavailable();
  return after;
}
async function reserveInstant(connection,paymentId,amount) {
  if(amount<=0n) throw unavailable();
  await adjust(connection,-amount);
  await event(connection,{paymentId,kind:'RESERVE',amount,reference:`reserve:${paymentId}`});
}
async function finishInstant(connection,paymentId,reserved,used) {
  if(used<0n || used>reserved || reserved<=0n) throw unavailable();
  const [[record]] = await connection.execute(`SELECT CAST(amount_paise AS CHAR) AS amount FROM pg5_funding_events WHERE gateway_code=? AND event_key=? AND event_type='RESERVE'`,[GATEWAY,digest(`reserve:${paymentId}`)]);
  if(!record || BigInt(record.amount)!==reserved) throw unavailable();
  // The payment row is locked by the caller. The unique finish event is a second line of defense.
  if(reserved>used) await adjust(connection,reserved-used);
  await event(connection,{paymentId,kind:'FINISH',amount:used,reference:`finish:${paymentId}`});
}
async function depositConfirmedFunding(connection,actor,amount,externalReference) {
  validateFundingReference(externalReference);
  const available=await adjust(connection,amount);
  await event(connection,{kind:'DEPOSIT',amount,reference:`external:${externalReference}`,actor,externalReference});
  return available;
}
async function recordT1Funding(connection,paymentId,actor,amount,externalReference) {
  validateFundingReference(externalReference);
  await event(connection,{paymentId,kind:'T1_FUNDED',amount,reference:`external:${externalReference}`,actor,externalReference});
}
export { availableFunding, reserveInstant, finishInstant, depositConfirmedFunding, recordT1Funding, validateFundingReference };
