import assert from "node:assert/strict";
import test from "node:test";
import { dispatchDmtPayout } from "../src/modules/payments/payout/dispatch/dmtPayoutExecution.js";

function fixture(outcome) {
  const calls = [];
  const repository = {
    async withDmtSubmissionLock(_id, work) { return work(this); },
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

test("recovery preserves reservations if command validation or marker commit fails", async () => {
  for (const step of ["getDmtPayoutCommand", "beginPayoutSubmission"]) {
    const { repository, provider, calls } = fixture(null);
    repository[step] = async () => { throw new Error("interrupted"); };
    await assert.rejects(dispatchDmtPayout(repository, provider, "request", { recovery: true }), /interrupted/);
    assert.ok(!calls.includes("submit") && !calls.includes("cancel"));
  }
});

test("a lost local commit after provider success routes to reconciliation without release", async () => {
  const { repository, provider, calls } = fixture({ requestId: "request", status: "SUCCESS", utr: "test-utr" });
  repository.applyVerifiedPayoutOutcome = async () => { throw new Error("commit interrupted"); };
  await dispatchDmtPayout(repository, provider, "request", { recovery: true });
  assert.deepEqual(calls, ["claim", "command", "begin", "submit", "unknown"]);
});

test("recovery advances past a full page of rejected records and wraps", async () => {
  await import("../src/modules/auth/setupEnv.js");
  const { createDmtPayoutWorker } = await import("../src/modules/payments/payout/dispatch/dmtPayoutWorker.js");
  const cursors = [], errors = [];
  const db = {
    async execute(sql, [cursor]) {
      assert.match(sql, /p.id > CAST\(\? AS UNSIGNED\)/);
      cursors.push(cursor);
      return [cursor === "0" ? Array.from({ length: 50 }, (_, i) => ({
        id: String(i + 1), mode: "invalid", state: "READY",
      })) : cursor === "50" ? [{ id: "51", mode: "IMPS", state: "READY" }] : []];
    },
    async getConnection() { throw new Error("isolated failure on next page"); },
  };
  const worker = createDmtPayoutWorker({
    db, env: { NIXASOFT_DMT_PAYOUT_ENABLED: "true", NIXASOFT_DMT_PAYOUT_API_TOKEN: "synthetic",
      DMT_PAYOUT_ALLOWED_MODES: "IMPS", DMT_PAYOUT_POLICY_REVISION: "v1" },
    fetchImpl: async () => assert.fail("unexpected provider request"),
    onError: (_, error) => errors.push(error),
  });
  await Promise.all([worker.sweep(), worker.sweep()]);
  await worker.sweep();
  assert.equal(errors[50].payoutId, "51");
  await worker.sweep();
  await worker.sweep();
  assert.deepEqual(cursors, ["0", "50", "51", "0"]);
});
