import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;

function decodeBase64(value) {
  if (typeof value !== "string" || !value) {
    throw new Error("Invalid Base64 data");
  }

  const decoded = Buffer.from(value, "base64");

  if (decoded.toString("base64") !== value) {
    throw new Error("Invalid Base64 data");
  }

  return decoded;
}

function decodeKey(encodedKey) {
  const key = decodeBase64(encodedKey);

  if (key.length !== KEY_LENGTH) {
    throw new Error("Invalid NixaSoft encryption key");
  }

  return key;
}

export function encryptPayload(payload, encodedKey) {
  const key = decodeKey(encodedKey);
  const iv = randomBytes(IV_LENGTH);

  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: TAG_LENGTH,
  });

  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);

  const tag = cipher.getAuthTag();

  return Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

export function decryptPayload(encryptedData, encodedKey) {
  const key = decodeKey(encodedKey);

  try {
    const data = decodeBase64(encryptedData);

    if (data.length <= IV_LENGTH + TAG_LENGTH) {
      throw new Error("Invalid payload length");
    }

    const iv = data.subarray(0, IV_LENGTH);

    const tag = data.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);

    const ciphertext = data.subarray(IV_LENGTH + TAG_LENGTH);

    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: TAG_LENGTH,
    });

    decipher.setAuthTag(tag);

    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);

    return JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new Error("Invalid NixaSoft encrypted payload");
  }
}
