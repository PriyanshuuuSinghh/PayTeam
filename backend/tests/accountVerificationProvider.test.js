import assert from "node:assert/strict";
import test from "node:test";
import { createAccountVerificationProvider } from "../src/modules/payments/payout/beneficiaries/verification/accountVerificationProvider.js";

const identity = {
  requestId: "db460b10-5c87-4f30-b492-e176f2b2c462",
  destinationFingerprint: "b".repeat(64),
};
const bank = {
  ...identity,
  accountNumber: "000123456789",
  ifscCode: "TEST0000123",
};
const proof = {
  ...identity,
  status: "VERIFIED",
  providerReference: "fixture-reference",
  evidenceReference: "fixture-evidence",
  validUntil: "2090-01-01T00:00:00.000Z",
  accountHolderName: "Verified Recipient",
};

test("verification adapter binds success to the exact request and bank fingerprint", async () => {
  const adapter = createAccountVerificationProvider({
    submit(command) {
      assert.ok(Object.isFrozen(command));
      return proof;
    },
    status(command) {
      assert.equal(Object.hasOwn(command, "accountNumber"), false);
      return proof;
    },
  });
  assert.deepEqual(await adapter.submit(bank), proof);
  assert.deepEqual(
    await adapter.status({ ...identity, providerReference: null }),
    proof,
  );
  await assert.rejects(adapter.submit({ ...bank, amount: "400" }), {
    code: "VERIFICATION_ADAPTER_INVALID",
  });
});

test("verification adapter rejects mismatched, expired or incomplete success evidence", async () => {
  for (const reply of [
    { ...proof, destinationFingerprint: "c".repeat(64) },
    { ...proof, evidenceReference: "" },
    { ...proof, accountHolderName: bank.accountNumber },
    { ...proof, validUntil: "2000-01-01T00:00:00.000Z" },
    { ...proof, accountNumber: bank.accountNumber },
    { ...proof, status: "SUBMITTED" },
  ]) {
    const adapter = createAccountVerificationProvider({
      submit: () => reply,
      status: () => reply,
    });
    await assert.rejects(adapter.submit(bank), {
      code: "VERIFICATION_ADAPTER_INVALID",
    });
  }
});
