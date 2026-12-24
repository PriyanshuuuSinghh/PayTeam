import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import { recipientNumberFingerprint } from "../recipients/recipientAccess.js";

const domain = "payteam:dmt-payout-dispatch:v1";
function key() {
  const raw = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
  const secret = Buffer.from(raw || "", "base64");
  if (secret.length !== 32 || secret.toString("base64") !== raw)
    throw new Error("DMT encryption key is unavailable");
  return createHmac("sha256", secret).update(domain).digest();
}

export function validateDmtDispatchDetails({
  payerId,
  numberFingerprint,
  mobileNumber,
  emailId,
  latitude,
  longitude,
}) {
  if (
    typeof mobileNumber !== "string" ||
    !/^[6-9]\d{9}$/.test(mobileNumber) ||
    recipientNumberFingerprint(payerId, mobileNumber) !== numberFingerprint ||
    typeof emailId !== "string" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailId) ||
    emailId.length > 254 ||
    !/^-?\d{1,3}(?:\.\d{1,8})?$/.test(latitude) ||
    Number(latitude) < -90 ||
    Number(latitude) > 90 ||
    !/^-?\d{1,3}(?:\.\d{1,8})?$/.test(longitude) ||
    Number(longitude) < -180 ||
    Number(longitude) > 180
  ) {
    throw new Error("Payout recipient contact or location is invalid");
  }
  return { mobileNumber, emailId, latitude, longitude };
}

export function encryptDmtDispatchDetails(payoutId, details) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(`${domain}:${payoutId}`));
  const bytes = Buffer.concat([
    cipher.update(JSON.stringify(details)),
    cipher.final(),
  ]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), bytes]);
}

export function decryptDmtDispatchDetails(payoutId, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 30 || bytes[0] !== 1)
    throw new Error("Invalid DMT dispatch payload");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key(),
    bytes.subarray(1, 13),
  );
  decipher.setAAD(Buffer.from(`${domain}:${payoutId}`));
  decipher.setAuthTag(bytes.subarray(13, 29));
  return JSON.parse(
    Buffer.concat([
      decipher.update(bytes.subarray(29)),
      decipher.final(),
    ]).toString("utf8"),
  );
}
