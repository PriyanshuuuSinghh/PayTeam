import assert from "node:assert/strict";
import test from "node:test";
import { dispatchDmtPayout } from "../src/modules/payments/payout/dmtPayoutExecution.js";

function fixture(outcome) {
  const calls = [];
  const repository = {
    async claimPayoutDispatch() {
      calls.push("claim");
      return { leaseToken: "lease" };
    },
    async getDmtPayoutCommand() {
      calls.push("command");
      return { requestId: "request" };
    },
    async beginPayoutSubmission() {
      calls.push("begin");
      return { submissionKey: "key" };
    },
    async markDmtPayoutPending(_id, _lease, providerReference) {
      calls.push(["pending", providerReference]);
    },
    async markPayoutSubmissionUnknown() {
      calls.push("unknown");
    },
    async applyVerifiedPayoutOutcome(_id, proof) {
      calls.push(proof);
    },
    async cancelUndispatchedPayout() {
      calls.push("cancel");
    },
  };
  const provider = {
    async initiate() {
      calls.push("submit");
      return outcome;
    },
  };
  return { repository, provider, calls };
}

test("TXP stays pending; definitive TXF uses the existing full reservation release", async () => {
  const pending = fixture({
    requestId: "request",
    status: "PENDING",
    providerReference: "txn",
  });
  await dispatchDmtPayout(pending.repository, pending.provider, "request");
  assert.deepEqual(pending.calls, [
    "claim",
    "command",
    "begin",
    "submit",
    ["pending", "txn"],
  ]);
  const failed = fixture({
    requestId: "request",
    status: "FAILED",
    providerReference: "txn",
  });
  await dispatchDmtPayout(failed.repository, failed.provider, "request");
  assert.equal(failed.calls.at(-1).status, "FAILED");
  assert.equal(failed.calls.at(-1).providerReference, "txn");
  assert.match(
    failed.calls.at(-1).evidenceReference,
    /^nixasoft:[a-f0-9]{64}$/,
  );
});

test("a successful initiation passes its UTR through to the durable funded record", async () => {
  const value = fixture({
    requestId: "request",
    status: "SUCCESS",
    providerReference: "NEXA12345",
    utr: "UTR123456",
  });
  await dispatchDmtPayout(value.repository, value.provider, "request");
  assert.deepEqual(value.calls.at(-1), {
    status: "SUCCESS",
    providerReference: "NEXA12345",
    utr: "UTR123456",
    evidenceReference: value.calls.at(-1).evidenceReference,
  });
});

test("a timeout never resubmits after the durable submission marker", async () => {
  const value = fixture(null);
  value.provider.initiate = async () => {
    value.calls.push("submit");
    throw new Error("timeout");
  };
  await dispatchDmtPayout(value.repository, value.provider, "request");
  assert.deepEqual(value.calls, [
    "claim",
    "command",
    "begin",
    "submit",
    "unknown",
  ]);
});
