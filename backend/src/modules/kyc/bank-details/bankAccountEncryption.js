import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const FORMAT_VERSION = 1;

function getEncryptionKey() {
  const encodedKey = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;

  if (!encodedKey) {
    throw new Error("Bank account encryption key is not configured");
  }

  const key = Buffer.from(encodedKey, "base64");

  if (key.length !== 32 || key.toString("base64") !== encodedKey) {
    throw new Error(
      "Bank account encryption key must be a valid 32-byte base64 key",
    );
  }

  return key;
}

function assertBankAccountEncryptionConfiguration() {
  const key = getEncryptionKey();
  key.fill(0);
  return true;
}

function fingerprintPayoutRecipientNumber(userId, number) {
  return fingerprintPayoutData([
    "payteam:payout-recipient-number:v1",
    userId,
    number,
  ]);
}

function fingerprintPayoutBankDestination(
  userId,
  recipientId,
  ifscCode,
  accountNumber,
  catalogue,
) {
  if (catalogue)
    return fingerprintPayoutData([
      "payteam:payout-bank-destination:v3",
      userId,
      recipientId,
      ifscCode,
      accountNumber,
      catalogue.id,
      catalogue.name,
      catalogue.holder,
    ]);
  return fingerprintPayoutData([
    "payteam:payout-bank-destination:v2",
    userId,
    recipientId,
    ifscCode,
    accountNumber,
  ]);
}

function fingerprintSavedBankIdentity(
  payerId,
  recipientId,
  ifscCode,
  accountNumber,
) {
  return fingerprintPayoutData([
    "payteam:dmt-saved-bank-identity:v1",
    payerId,
    recipientId,
    ifscCode,
    accountNumber,
  ]);
}

function fingerprintPayinRecovery(payloadHash) {
  return fingerprintPayoutData(["payteam:production-payin-recovery:v1", payloadHash]);
}

function fingerprintPayoutRecovery(payloadHash) {
  return fingerprintPayoutData(["payteam:production-dmt-recovery:v1", payloadHash]);
}

function fingerprintPayoutData(fields) {
  const key = getEncryptionKey();
  try {
    return crypto
      .createHmac("sha256", key)
      .update(JSON.stringify(fields))
      .digest("hex");
  } finally {
    key.fill(0);
  }
}

function encryptAccountNumber(accountNumber) {
  if (typeof accountNumber !== "string" || !/^\d{9,18}$/.test(accountNumber)) {
    throw new Error("Invalid bank account number");
  }

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const ciphertext = Buffer.concat([
    cipher.update(accountNumber, "utf8"),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  // Format: version (1 byte) + IV (12 bytes) + auth tag (16 bytes) + ciphertext
  return Buffer.concat([
    Buffer.from([FORMAT_VERSION]),
    iv,
    authTag,
    ciphertext,
  ]);
}

function decryptAccountNumber(encryptedData) {
  if (!Buffer.isBuffer(encryptedData) || encryptedData.length < 30) {
    throw new Error("Invalid encrypted bank account data");
  }

  const version = encryptedData[0];

  if (version !== FORMAT_VERSION) {
    throw new Error("Unsupported bank account encryption format");
  }

  const key = getEncryptionKey();

  const iv = encryptedData.subarray(1, 13);
  const authTag = encryptedData.subarray(13, 29);
  const ciphertext = encryptedData.subarray(29);

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return plaintext.toString("utf8");
}

const PREVIEW_TTL_MS = 5 * 60 * 1000;
const PREVIEW_AAD = "payteam:bank-verification-preview:v1";

// Separate key domain from persisted account-number ciphertext. The receipt
// is opaque to the browser and authenticated to the current customer.
function previewKey() {
  const key = getEncryptionKey();
  try {
    return crypto.createHmac("sha256", key).update(PREVIEW_AAD).digest();
  } finally {
    key.fill(0);
  }
}

function createBankPreviewToken(
  userId,
  caseId,
  bankDetails,
  verification,
  now = Date.now(),
) {
  const key = previewKey();
  try {
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    cipher.setAAD(Buffer.from(`${PREVIEW_AAD}:${String(userId)}`, "utf8"));
    const payload = JSON.stringify({
      caseId: String(caseId),
      expiresAt: now + PREVIEW_TTL_MS,
      bankDetails,
      verification,
    });
    const ciphertext = Buffer.concat([
      cipher.update(payload, "utf8"),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
      "base64url",
    );
  } finally {
    key.fill(0);
  }
}

function readBankPreviewToken(userId, token, now = Date.now()) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,4096}$/.test(token))
    throw new Error("Invalid bank verification preview");
  const key = previewKey();
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token)
      throw new Error("Invalid bank verification preview");
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      key,
      bytes.subarray(0, IV_LENGTH),
    );
    decipher.setAAD(Buffer.from(`${PREVIEW_AAD}:${String(userId)}`, "utf8"));
    decipher.setAuthTag(bytes.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH));
    const payload = JSON.parse(
      Buffer.concat([
        decipher.update(bytes.subarray(IV_LENGTH + AUTH_TAG_LENGTH)),
        decipher.final(),
      ]).toString("utf8"),
    );
    if (
      !Number.isSafeInteger(payload.expiresAt) ||
      payload.expiresAt <= now ||
      !/^[1-9]\d*$/.test(payload.caseId) ||
      !/^\d{9,18}$/.test(payload.bankDetails?.accountNumber || "") ||
      !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(payload.bankDetails?.ifscCode || "") ||
      typeof payload.verification?.accountHolderName !== "string" ||
      !payload.verification.accountHolderName.trim() ||
      typeof payload.verification?.bankName !== "string" ||
      !payload.verification.bankName.trim()
    )
      throw new Error("Invalid bank verification preview");
    return payload;
  } catch {
    throw new Error("Bank verification preview is invalid or expired");
  } finally {
    key.fill(0);
  }
}

export {
  fingerprintPayinRecovery,
  fingerprintPayoutRecovery,
  createBankPreviewToken,
  readBankPreviewToken,
  assertBankAccountEncryptionConfiguration,
  encryptAccountNumber,
  fingerprintPayoutBankDestination,
  fingerprintSavedBankIdentity,
  fingerprintPayoutRecipientNumber,
  decryptAccountNumber,
};
