import assert from "node:assert/strict";
import test from "node:test";
import { requestIdtoBankVerification } from "../src/modules/kyc/bank-details/idtoBankClient.js";
import { createAccountVerificationProvider } from "../src/modules/payments/payout/beneficiaries/verification/accountVerificationProvider.js";
import { createDmtIdtoAdapter } from "../src/modules/payments/payout/providers/idto/dmtIdtoAdapter.js";

const command = {
  requestId: "db460b10-5c87-4f30-b492-e176f2b2c462",
  destinationFingerprint: "b".repeat(64),
  accountNumber: "000123456789",
  ifscCode: "TEST0000123",
};
const config = {
  IDTO_CLIENT_ID: "fixture-client",
  IDTO_API_KEY: "fixture-key",
  IDTO_BASE_URL: "https://fixture.invalid/",
};
const data = {
  account_number: "XXXX6789",
  account_ifsc: command.ifscCode,
  account_status: "fixture-valid",
  account_holder_name: "Someone Else",
};
const approved = {
  status: "success",
  error_code: null,
  tranx_id: "fixture-transaction",
  data,
};

function adapter(fetchImpl, confirmsSubmittedDestination = () => true) {
  return createAccountVerificationProvider(
    createDmtIdtoAdapter({
      verifiedAccountStatus: "fixture-valid",
      evidenceTtlSeconds: 60,
      confirmsSubmittedDestination,
      request: (input) =>
        requestIdtoBankVerification(input, { config, fetchImpl }),
    }),
  );
}

test("DMT uses the KYC transport, exact saved IFSC and account, and the stable provider request key", async () => {
  let submissions = 0;
  const client = adapter(async (url, options) => {
    submissions++;
    assert.equal(url, "https://fixture.invalid/v2/verify/bank_verification");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["Idempotency-Key"], command.requestId);
    assert.deepEqual(JSON.parse(options.body), {
      account_number: command.accountNumber,
      ifsc_code: command.ifscCode,
      reference_id: command.requestId,
    });
    return Response.json(approved);
  });
  const result = await client.submit(command);
  assert.equal(result.status, "VERIFIED");
  assert.equal(result.accountHolderName, "Someone Else");
  assert.equal(result.destinationFingerprint, command.destinationFingerprint);
  assert.doesNotMatch(
    JSON.stringify(result),
    new RegExp(command.accountNumber),
  );
  assert.equal(
    (
      await client.status({
        requestId: command.requestId,
        destinationFingerprint: command.destinationFingerprint,
        providerReference: result.providerReference,
      })
    ).status,
    "UNKNOWN",
  );
  assert.equal(submissions, 1);
});

test("a matching suffix, holder and IFSC still require contract-backed binding to the exact request", async () => {
  const issuedFor = { ...command, accountNumber: "111123456789" };
  const client = adapter(
    () => Response.json(approved),
    (submitted) => submitted.accountNumber === issuedFor.accountNumber,
  );
  assert.equal((await client.submit(command)).status, "UNKNOWN");
});

test("DMT rejects invalid, mismatched, contradictory and incomplete provider responses", async () => {
  const failed = { ...approved, error_code: "IDTO_202", data: null };
  assert.equal(
    (await adapter(() => Response.json(failed)).submit(command)).status,
    "FAILED",
  );
  for (const response of [
    { ...approved, data: { ...data, account_ifsc: "TEST0000456" } },
    { ...approved, data: { ...data, account_number: "XXXX6788" } },
    { ...approved, data: { ...data, account_status: "unsupported" } },
    { ...approved, data: { ...data, failure_reason: "rejected" } },
    {
      ...approved,
      data: { ...data, account_holder_name: command.accountNumber },
    },
    { ...approved, error_code: "IDTO_202" },
    { ...approved, error_code: undefined },
    { ...approved, tranx_id: undefined },
  ])
    assert.equal(
      (await adapter(() => Response.json(response)).submit(command)).status,
      "UNKNOWN",
    );
  assert.equal(
    (
      await adapter(() => Response.json(approved, { status: 503 })).submit(
        command,
      )
    ).status,
    "UNKNOWN",
  );
  await assert.rejects(
    adapter(() => {
      throw new Error("fixture timeout");
    }).submit(command),
    /fixture timeout/,
  );
});
