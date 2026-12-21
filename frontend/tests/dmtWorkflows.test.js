import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setSessionTag } from "../src/api/sessionState.js";
import {
  readRecentRecipients,
  rememberRecentRecipient,
  syncRecipientSession,
} from "../src/myapp/services/payout/recipient/recipientStorage.js";
import {
  storedPayoutAttempt,
  storageFailure,
} from "../src/myapp/services/payout/transfer/payoutAttemptStorage.js";

// Exercise the actual API adapter, substituting only its browser Axios client.
const clientUrl = "data:text/javascript,export default {}";
const client = (await import(clientUrl)).default;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      specifier === "../../../api/axios" &&
      context.parentURL.endsWith("/dmtApi.js")
    )
      return { shortCircuit: true, url: clientUrl };
    return next(specifier, context);
  },
});
const api = await import("../src/myapp/services/payout/dmtApi.js");
const { executePayout, recoverPayout } =
  await import("../src/myapp/services/payout/transfer/usePayoutTransfer.js");
hooks.deregister();

const response = (data) => ({ data: { data } });
const terms = {
  recipientId: "20",
  beneficiaryId: "30",
  mode: "IMPS",
  amount: "100.00",
};
const preview = { id: "preview", fingerprint: "initial" };
const reviewed = { id: "reviewed", fingerprint: "checked" };
const quote = { id: "quote", fingerprint: "final", fundingMode: "WALLET" };

function fixture(t) {
  const storage = new Map();
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage",
  );
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      setItem: (key, value) => storage.set(key, value),
      getItem: (key) => storage.get(key) ?? null,
      removeItem: (key) => storage.delete(key),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else delete globalThis.sessionStorage;
    delete client.post;
    delete client.get;
  });
  return {
    payout: { terms, review: preview },
    userId: "10",
    recipientId: terms.recipientId,
    bankId: terms.beneficiaryId,
    recipientNumber: "+919000000000",
    email: " user@example.test ",
    location: { latitude: "12.00000000", longitude: "77.00000000" },
    attemptRef: { current: null },
    setPayoutProgress() {},
    onPrepared(record) {
      assert.deepEqual(storedPayoutAttempt("10"), record);
    },
  };
}

test("wallet payout persists before dispatch and retries an unknown outcome with the same quote and key", async (t) => {
  const input = fixture(t);
  const calls = [];
  client.post = async (path, body, options) => {
    calls.push([path, body, options]);
    if (path === "/dmt/payout-preview") return response(preview);
    if (path === "/dmt/payout-preview/review") return response(reviewed);
    if (path === "/dmt/payout-quotes") return response(quote);
    assert.equal(path, "/dmt/payout-pay");
    const key = options.headers["Idempotency-Key"];
    assert.match(key, /^[a-f0-9-]{36}$/);
    assert.deepEqual(
      JSON.parse(sessionStorage.getItem("payteam.dmt.payout-attempt.10")),
      { key, recipientId: "20", bankId: "30" },
    );
    assert.equal(storedPayoutAttempt("11"), null);
    if (calls.length === 4) throw new Error("Connection lost");
    return response({ payoutId: "40", status: "PENDING" });
  };
  input.payout.review = await api.previewDmtPayout(terms);
  await assert.rejects(executePayout(input), /Connection lost/);
  const saved = storedPayoutAttempt("10");
  assert.deepEqual(await executePayout(input), {
    payoutId: "40",
    status: "PENDING",
  });
  assert.deepEqual(calls.slice(0, 3), [
    ["/dmt/payout-preview", terms, undefined],
    ["/dmt/payout-preview/review", { ...terms, ...preview }, undefined],
    [
      "/dmt/payout-quotes",
      { ...terms, ...reviewed, fundingMode: "WALLET" },
      undefined,
    ],
  ]);
  assert.deepEqual(calls[3], [
    "/dmt/payout-pay",
    {
      quoteId: "quote",
      fingerprint: "final",
      mode: "IMPS",
      recipientNumber: "9000000000",
      emailId: "user@example.test",
      ...input.location,
    },
    { headers: { "Idempotency-Key": saved.key } },
  ]);
  assert.equal(calls.length, 5);
  assert.deepEqual(calls[4], calls[3]);
});

test("changed funding, expired review and failed storage prevent dispatch", async (t) => {
  const input = fixture(t);
  let fundingMode = "OTHER";
  let expired = true;
  client.post = async (path) => {
    if (path === "/dmt/payout-preview/review") {
      if (expired) throw new Error("DMT_PREVIEW_EXPIRED");
      return response(reviewed);
    }
    assert.equal(path, "/dmt/payout-quotes");
    return response({ ...quote, fundingMode });
  };
  await assert.rejects(executePayout(input), /DMT_PREVIEW_EXPIRED/);
  expired = false;
  await assert.rejects(executePayout(input), /funding choice changed/);
  fundingMode = "WALLET";
  sessionStorage.setItem = () => {
    throw new Error("Storage denied");
  };
  await assert.rejects(executePayout(input), { message: storageFailure });
  assert.equal(input.attemptRef.current, null);
  assert.equal(storedPayoutAttempt("10"), null);
});

test("only a matching recipient and bank can reuse a missing attempt key", async (t) => {
  const input = fixture(t);
  const prior = { key: "previous-key", bankId: "30", recipientId: "20" };
  const missing = { response: { status: 404, data: { code: "NOT_FOUND" } } };
  client.get = async (path) => {
    assert.equal(path, "/dmt/payout-attempts/previous-key");
    throw missing;
  };
  await assert.rejects(recoverPayout(prior, "21", "30"), missing);
  await assert.rejects(recoverPayout(prior, "20", "31"), missing);
  assert.equal(await recoverPayout(prior, "20", "30"), null);
  client.get = async () => response({ payoutId: "41", status: "UNKNOWN" });
  assert.deepEqual(await recoverPayout(prior, "20", "30"), {
    payoutId: "41",
    status: "UNKNOWN",
  });
  client.post = async (path, body, options) => {
    if (path === "/dmt/payout-preview/review") return response(reviewed);
    if (path === "/dmt/payout-quotes") return response(quote);
    assert.equal(options.headers["Idempotency-Key"], prior.key);
    return response({});
  };
  await assert.rejects(
    executePayout({ ...input, activeAttemptKey: prior.key }),
    /reference missing/,
  );
  assert.deepEqual(storedPayoutAttempt("10"), prior);
});

test("bank verification binds the fee, retry flag and explicit decision to the original IDs", async (t) => {
  fixture(t);
  const fee = { chargePaise: "450", schemeVersionId: "12", feeWaived: false };
  const controller = new AbortController();
  client.get = async (path, options) => {
    assert.equal(options.signal, controller.signal);
    if (path === "/dmt/verification-fees/30") return response(fee);
    assert.equal(path, "/dmt/recipients/20/banks/30/destination");
    return response({ beneficiaryId: "30" });
  };
  const calls = [];
  client.post = async (path, body) => {
    calls.push([path, body]);
    return response({ attemptId: "42" });
  };
  const current = await api.quoteVerificationFee("30", controller.signal);
  const { attemptId } = await api.recordVerification("30", current, true);
  assert.deepEqual(calls, [
    [
      "/dmt/verification-requests",
      {
        beneficiaryId: "30",
        expectedChargePaise: "450",
        expectedSchemeVersionId: "12",
        expectedFeeWaived: false,
        retryUnknown: true,
      },
    ],
  ]);
  await api.decideVerification("30", attemptId, "accept");
  assert.deepEqual(calls[1], [
    "/dmt/verification-decisions",
    { beneficiaryId: "30", attemptId: "42", decision: "accept" },
  ]);
  await api.readVerifiedBankDestination("20", "30", controller.signal);
});

test("recent lookups are capped, deduplicated and isolated by user and session", (t) => {
  setSessionTag("first");
  t.after(() => {
    setSessionTag(null);
    syncRecipientSession(null, null);
  });
  for (const id of ["1", "2", "3", "4", "3"]) {
    rememberRecentRecipient(
      "10",
      "first",
      { recipientId: id },
      "+91900000000" + id,
    );
  }
  assert.deepEqual(
    readRecentRecipients("10", "first").map((entry) => entry.id),
    ["3", "4", "2"],
  );
  assert.deepEqual(readRecentRecipients("11", "first"), []);
  setSessionTag("next");
  assert.deepEqual(readRecentRecipients("10", "first"), []);
  assert.equal(
    rememberRecentRecipient(
      "10",
      "first",
      { recipientId: "5" },
      "+919000000005",
    ),
    null,
  );
  syncRecipientSession("10", "next");
  assert.deepEqual(readRecentRecipients("10", "next"), []);
});
