import { createHash } from "node:crypto";
import { createDmtNixasoftPayout } from "../providers/nixasoft/dmtNixasoftPayout.js";

export function evidenceReference(outcome) {
  return (
    "nixasoft:" +
    createHash("sha256")
      .update(
        JSON.stringify({
          requestId: outcome.requestId,
          providerReference: outcome.providerReference,
          status: outcome.status,
          utr: outcome.utr || "",
        }),
      )
      .digest("hex")
  );
}

export function configuredDmtPayoutProvider(
  env = process.env,
  fetchImpl = globalThis.fetch,
) {
  if (env.NIXASOFT_DMT_PAYOUT_ENABLED !== "true") return null;
  return createDmtNixasoftPayout({
    token: env.NIXASOFT_DMT_PAYOUT_API_TOKEN,
    fetchImpl,
    timeoutMs: Number(env.NIXASOFT_DMT_PAYOUT_TIMEOUT_MS || 15000),
  });
}

export async function dispatchDmtPayout(repository, provider, requestId, { recovery = false } = {}) {
  if (!provider) throw new Error("DMT payout provider is disabled");
  return repository.withDmtSubmissionLock(requestId, locked =>
    dispatchLockedPayout(locked, provider, requestId, recovery));
}

async function dispatchLockedPayout(repository, provider, requestId, recovery) {
  const claimed = await repository.claimPayoutDispatch(requestId);
  if (!claimed) return null;
  let command;
  let begun;
  try {
    command = await repository.getDmtPayoutCommand(requestId);
    if (!command) throw new Error("DMT payout command is unavailable");
    begun = await repository.beginPayoutSubmission(
      requestId,
      claimed.leaseToken,
    );
  } catch (error) {
    // A failed recovery check is not authority to release a persisted hold.
    if (recovery) throw error;
    const cancelled = await repository.cancelUndispatchedPayout(requestId, claimed.leaseToken);
    if (!cancelled) throw error;
    return { requestId, status: "CANCELLED" };
  }
  if (!begun) return null;
  // No retries after the SUBMITTING marker. A crash or transport failure leaves
  // the reservation held until an authenticated status resolution is available.
  try {
    const outcome = await provider.initiate(command);
    if (outcome.requestId !== requestId)
      throw new Error("Mismatched provider payout request");
    if (outcome.status === "SUCCESS" || outcome.status === "FAILED") {
      await repository.applyVerifiedPayoutOutcome(requestId, {
        status: outcome.status,
        evidenceReference: evidenceReference(outcome),
        providerReference: outcome.providerReference,
        utr: outcome.utr || null,
      });
    } else if (outcome.status === "PENDING") {
      await repository.markDmtPayoutPending(
        requestId,
        claimed.leaseToken,
        outcome.providerReference,
      );
    } else {
      await repository.markPayoutSubmissionUnknown(
        requestId,
        claimed.leaseToken,
      );
    }
  } catch {
    // Do not retry a request whose submission may have reached the provider.
    await repository.markPayoutSubmissionUnknown(requestId, claimed.leaseToken);
  }
  return { requestId };
}
