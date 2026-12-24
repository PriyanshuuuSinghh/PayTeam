import assert from "node:assert/strict";
import test from "node:test";
import { recipientNumberFingerprint } from "../src/modules/payments/payout/recipients/recipientAccess.js";
import {
  decryptDmtDispatchDetails,
  encryptDmtDispatchDetails,
  validateDmtDispatchDetails,
} from "../src/modules/payments/payout/dispatch/dmtDispatchDetails.js";

test("DMT dispatch contact is encrypted, payout-bound and tied to the saved recipient", () => {
  const previous = process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
  process.env.BANK_ACCOUNT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString(
    "base64",
  );
  try {
    const input = {
      payerId: "23",
      numberFingerprint: recipientNumberFingerprint("23", "+917005081183"),
      mobileNumber: "7005081183",
      emailId: "recipient@example.com",
      latitude: "22.30715900",
      longitude: "73.18122100",
    };
    const details = validateDmtDispatchDetails(input);
    const encrypted = encryptDmtDispatchDetails("101", details);
    assert.ok(!encrypted.includes(Buffer.from(input.mobileNumber)));
    assert.deepEqual(decryptDmtDispatchDetails("101", encrypted), details);
    assert.throws(() => decryptDmtDispatchDetails("102", encrypted));
    assert.throws(() =>
      validateDmtDispatchDetails({ ...input, mobileNumber: "7005081184" }),
    );
    assert.throws(() =>
      validateDmtDispatchDetails({ ...input, payerId: "24" }),
    );
  } finally {
    if (previous === undefined) delete process.env.BANK_ACCOUNT_ENCRYPTION_KEY;
    else process.env.BANK_ACCOUNT_ENCRYPTION_KEY = previous;
  }
});
