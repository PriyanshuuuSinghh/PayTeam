import assert from "node:assert/strict";
import test from "node:test";
import { createAccountVerificationProvider } from "../src/modules/payments/payout/accountVerificationProvider.js";
import {
  createDmtNixasoftAdapter,
  configuredDmtNixasoftExecution,
} from "../src/modules/payments/payout/dmtNixasoftAdapter.js";

const command = {
  requestId: "db460b10-5c87-4f30-b492-e176f2b2c462",
  destinationFingerprint: "b".repeat(64),
  accountNumber: "000123456789",
  ifscCode: "TEST0000123",
};
const success = {
  data: {
    failure_reason: null,
    account_number: "********6789",
    userI: null,
    is_valid: true,
    account_holder_name: "Actual Holder",
    account_ifsc: command.ifscCode,
    npci_error_code: "00",
  },
};
const client = (fetchImpl) =>
  createAccountVerificationProvider(
    createDmtNixasoftAdapter({
      token: "synthetic-token",
      fetchImpl,
      evidenceTtlSeconds: 300,
    }),
  );

test("DMT submits the saved account and global IFSC as NixaSoft form fields and offers the returned name", async () => {
  let calls = 0;
  const provider = client(async (url, options) => {
    calls++;
    assert.equal(url, "https://api.nixasoft.in/api/verification");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.apiToken, "synthetic-token");
    assert.equal(options.redirect, "error");
    assert.ok(options.body instanceof FormData);
    assert.deepEqual(Object.fromEntries(options.body), {
      type: "bankverification",
      accountNumber: command.accountNumber,
      ifscCode: command.ifscCode,
      requestId: command.requestId,
    });
    return Response.json(success);
  });
  const result = await provider.submit(command);
  assert.equal(result.status, "VERIFIED");
  assert.equal(result.accountHolderName, "Actual Holder");
  assert.equal(result.evidenceReference, `NIXASOFT:${command.requestId}`);
  assert.doesNotMatch(
    JSON.stringify(result),
    new RegExp(command.accountNumber),
  );
  assert.equal(calls, 1);
});

test("DMT does not verify an invalid result, changed IFSC, wrong suffix, or incomplete evidence", async () => {
  const cases = [
    [{ ...success, data: { ...success.data, is_valid: false } }, "FAILED"],
    [
      { ...success, data: { ...success.data, account_ifsc: "TEST0000456" } },
      "UNKNOWN",
    ],
    [
      { ...success, data: { ...success.data, account_number: "********6788" } },
      "UNKNOWN",
    ],
    [
      { ...success, data: { ...success.data, account_holder_name: "" } },
      "UNKNOWN",
    ],
    [
      { ...success, data: { ...success.data, npci_error_code: "01" } },
      "UNKNOWN",
    ],
  ];
  for (const [body, expected] of cases)
    assert.equal(
      (await client(() => Response.json(body)).submit(command)).status,
      expected,
    );
  assert.equal(
    (
      await client(() => Response.json(success, { status: 503 })).submit(
        command,
      )
    ).status,
    "UNKNOWN",
  );
  assert.equal(
    (await client(() => Response.json({ data: null })).submit(command)).status,
    "UNKNOWN",
  );
  const provider = client(() => {
    throw new Error("timeout");
  });
  await assert.rejects(provider.submit(command), /timeout/);
  assert.equal(
    (
      await provider.status({
        requestId: command.requestId,
        destinationFingerprint: command.destinationFingerprint,
        providerReference: null,
      })
    ).status,
    "UNKNOWN",
  );
});

test("production DMT execution needs its own enabled verification token and evidence lifetime", () => {
  assert.equal(
    configuredDmtNixasoftExecution({
      NIXASOFT_SILVER_PG_5_API_TOKEN: "synthetic-token",
    }),
    null,
  );
  const env = {
    NIXASOFT_DMT_VERIFICATION_ENABLED: "true",
    NIXASOFT_DMT_VERIFICATION_API_TOKEN: "synthetic-token",
    NIXASOFT_DMT_VERIFICATION_EVIDENCE_TTL_SECONDS: "300",
  };
  assert.equal(
    configuredDmtNixasoftExecution(env).eligible({ catalogueBankId: "725" }),
    true,
  );
  assert.throws(
    () =>
      configuredDmtNixasoftExecution({
        ...env,
        NIXASOFT_DMT_VERIFICATION_API_TOKEN: "",
      }),
    /configuration/,
  );
});
