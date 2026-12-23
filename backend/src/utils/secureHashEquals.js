import crypto from "node:crypto";

export function secureHashEquals(storedHash, expectedHash) {
  if (
    typeof storedHash !== "string" ||
    typeof expectedHash !== "string" ||
    !/^[a-f0-9]{64}$/i.test(storedHash) ||
    !/^[a-f0-9]{64}$/i.test(expectedHash)
  ) {
    return false;
  }
  const stored = Buffer.from(storedHash, "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return (
    stored.length === expected.length &&
    crypto.timingSafeEqual(stored, expected)
  );
}
