import assert from "node:assert/strict";
import test from "node:test";
import { createAccountVerificationProvider } from "../src/modules/payments/payout/beneficiaries/verification/accountVerificationProvider.js";
import {
  createDmtNixasoftAdapter,
  configuredDmtNixasoftExecution,
} from "../src/modules/payments/payout/providers/nixasoft/dmtNixasoftAdapter.js";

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


test("development diagnostics explain unknown results without exposing provider values", async (t) => {
  const log = t.mock.method(console, "info", () => {});
  const env = {
    APP_ENV: "development",
    NIXASOFT_DMT_VERIFICATION_ENABLED: "true",
    NIXASOFT_DMT_VERIFICATION_API_TOKEN: "private-test-token",
    NIXASOFT_DMT_VERIFICATION_EVIDENCE_TTL_SECONDS: "300",
  };
  const responseWithNumericCode = {
    data: { ...success.data, npci_error_code: 0, failure_reason: "private-provider-text" },
  };
  const cases = [
    [() => new Response("private-provider-text", { status: 403 }), "HTTP_ERROR"],
    [() => new Response("private-provider-text"), "INVALID_JSON"],
    [() => Response.json({ data: null }), "MISSING_DATA"],
    [() => Response.json({ data: { ...success.data, account_ifsc: "OTHER000123" } }), "DESTINATION_MISMATCH"],
    [() => Response.json(responseWithNumericCode), "INVALID_VERIFICATION_EVIDENCE"],
  ];
  for (const [fetchImpl, reason] of cases) {
    const { adapter } = configuredDmtNixasoftExecution(env, fetchImpl);
    assert.equal((await adapter.submit(command)).status, "UNKNOWN");
    const entry = log.mock.calls.at(-1).arguments[1];
    assert.equal(entry.reason, reason);
    assert.equal(entry.requestId, command.requestId);
    assert.equal(typeof entry.elapsedMs, "number");
  }
  const entry = log.mock.calls.at(-1).arguments[1];
  assert.equal(entry.fields.npci_error_code, "number");
  assert.equal(entry.npciSuccess, false);
  assert.equal(entry.accountMatches, true);
  assert.equal(entry.ifscMatches, true);
  const logged = JSON.stringify(log.mock.calls.map((call) => call.arguments));
  for (const secret of [
    env.NIXASOFT_DMT_VERIFICATION_API_TOKEN,
    command.accountNumber,
    command.ifscCode,
    command.destinationFingerprint,
    "********6789",
    "Actual Holder",
    "OTHER000123",
    "private-provider-text",
  ]) assert.equal(logged.includes(secret), false);
  const before = log.mock.callCount();
  for (const APP_ENV of ["production", "test", undefined]) {
    const { adapter } = configuredDmtNixasoftExecution(
      { ...env, APP_ENV },
      () => Response.json(success),
    );
    assert.equal((await adapter.submit(command)).status, "VERIFIED");
  }
  assert.equal(log.mock.callCount(), before);
});
