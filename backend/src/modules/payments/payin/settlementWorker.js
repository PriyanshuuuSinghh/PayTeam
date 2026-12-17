import { storedPaymentDiagnostic } from "./pg5Diagnostics.js";
import { safeProviderDiagnostic } from "./nixaPayin.client.js";

// Runs only in the PayTeam API process. No customer session or browser is needed.
// Each refresh and release reuses the repository's transactional/owner-scoped lifecycle.
export function createPayinSettlementWorker({
  repository,
  service,
  intervalMs = 30000,
  retryDelayMs = 300000,
  pendingDelayMs = 60000,
  gatewayCode = null,
  canVerify = () => true,
  now = Date.now,
  onError = console.error,
}) {
  if (!Number.isInteger(intervalMs) || intervalMs < 10)
    throw new Error("Invalid PG5 worker interval");
  if (!Number.isInteger(retryDelayMs) || retryDelayMs < 10)
    throw new Error("Invalid verification retry delay");
  if (!Number.isInteger(pendingDelayMs) || pendingDelayMs < 10)
    throw new Error("Invalid pending verification delay");
  const cursors = { verify: "0", release: "0" };
  const retries = new Map();
  const maxTracked = 10000;
  const maxDelay = Math.max(retryDelayMs, 1800000);
  let stopped = true,
    timer,
    running = null;
  function errorCode(error) {
    return typeof error?.code === "string" &&
      /^(?:PG5_|PG3_|PG2_|PG1_|PREMIUM_PG3_|ER_)[A-Z0-9_]{1,80}$/.test(
        error.code,
      )
      ? error.code
      : "PG5_JOB_ERROR";
  }
  function report(kind, error, details = {}) {
    try {
      onError("[PayTeam pay-in settlement worker]", {
        ...(gatewayCode ? { gatewayCode } : {}),
        kind,
        code: errorCode(error),
        ...details,
      });
    } catch {
      /* reporting must not stop processing */
    }
  }
  function deferJob(id, delay, reviewCode) {
    retries.delete(id);
    if (retries.size >= maxTracked) retries.delete(retries.keys().next().value);
    retries.set(id, { delay, nextAt: now() + delay, reviewCode });
  }
  async function batch(kind) {
    let rows;
    try {
      rows = await repository.listProviderSettlementJobs(kind, cursors[kind]);
    } catch (error) {
      report(kind, error, { stage: "job_query" });
      return;
    }
    if (!rows.length) {
      cursors[kind] = "0";
      return;
    }
    const failures = new Map();
    for (const row of rows) {
      if (stopped) break;
      cursors[kind] = row.id;
      const retryKey = kind + ":" + row.id;
      const previous = retries.get(retryKey);
      if (previous && previous.nextAt > now()) continue;
      try {
        if (kind === "release") {
          await repository.releaseProviderT1({ requestId: row.requestId });
          retries.delete(retryKey);
        } else {
          const result = await service.refresh({
            userId: row.userId,
            requestId: row.requestId,
          });
          // An absent provider order is unresolved, not failed. Avoid repeatedly
          // querying it every sweep while allowing manual owner verification.
          if (result?.providerLookup === "NOT_FOUND") {
            deferJob(
              retryKey,
              Math.min(maxDelay, previous ? previous.delay * 2 : retryDelayMs),
            );
          } else if (
            Number.isInteger(result?.verificationRetryAfterSeconds) &&
            result.verificationRetryAfterSeconds > 0 &&
            result.verificationRetryAfterSeconds <= 120
          ) {
            deferJob(
              retryKey,
              result.verificationRetryAfterSeconds * 1000,
            );
          } else if (result?.status === "PENDING") {
            // Normal pending is not an error. Check again at a modest cadence;
            // customer-initiated verification is independent of this worker delay.
            deferVerification(row.id, pendingDelayMs);
          } else {
            retries.delete(retryKey);
          }
        }
      } catch (error) {
        if (["PG5_RECOVERY_REVIEW", "FINANCIAL_KYC_REQUIRED", "FINANCIAL_KYC_CONFIG_INVALID"].includes(error?.code)) {
          // Retry outstanding obligations and report each unchanged hold only once.
          if (previous?.reviewCode !== error.code)
            report(kind, error, { stage: "eligibility_review", paymentId: row.id, code: error.code,
              retryInSeconds: Math.ceil(maxDelay / 1000) });
          deferJob(retryKey, maxDelay, error.code);
          continue;
        }
        if (kind !== "verify") {
          const saved = storedPaymentDiagnostic(error);
          const delay = Math.min(maxDelay, previous ? previous.delay * 2 : retryDelayMs);
          deferJob(retryKey, delay);
          report(kind, error, { stage: saved?.stage ?? "release_transaction", retryInSeconds: Math.ceil(delay / 1000) });
          continue;
        }
        const delay = Math.min(
          maxDelay,
          previous ? previous.delay * 2 : retryDelayMs,
        );
        deferJob(retryKey, delay);
        const code = errorCode(error);
        const cause =
          typeof error?.verificationCause === "string" &&
          /^(?:PG5_|PG3_|PG2_|PG1_|PREMIUM_PG3_|ER_)[A-Z0-9_]{1,80}$/.test(
            error.verificationCause,
          )
            ? error.verificationCause
            : undefined;
        const saved = storedPaymentDiagnostic(error);
        const stage =
          saved?.stage ??
          (["provider_status", "apply_verified_status"].includes(
            error?.verificationStage,
          )
            ? error.verificationStage
            : undefined);
        const diagnostic = safeProviderDiagnostic(
          error?.verificationDiagnostic,
        );
        const key = [
          code,
          cause,
          stage,
          diagnostic.reason,
          diagnostic.httpStatus,
          diagnostic.providerStatus,
        ].join(":");
        const group = failures.get(key) ?? {
          error,
          cause,
          stage,
          diagnostic,
          count: 0,
          retryInMs: delay,
        };
        group.count++;
        group.retryInMs = Math.min(group.retryInMs, delay);
        failures.set(key, group);
      }
    }
    for (const group of failures.values())
      report(kind, group.error, {
        ...(group.cause ? { cause: group.cause } : {}),
        ...(group.stage ? { stage: group.stage } : {}),
        ...group.diagnostic,
        count: group.count,
        retryInSeconds: Math.ceil(group.retryInMs / 1000),
      });
    if (rows.length < 10) cursors[kind] = "0";
  }
  async function sweep() {
    // Due settlements are processed first; provider outages cannot block their release indefinitely.
    for (const [id, retry] of retries)
      if (retry.nextAt + 86400000 < now()) retries.delete(id);
    await batch("release");
    if (!stopped && canVerify()) await batch("verify");
  }
  function schedule(delay) {
    timer = setTimeout(() => {
      if (stopped) return;
      running = sweep()
        .catch((error) => report("sweep", error))
        .finally(() => {
          running = null;
          if (!stopped) schedule(intervalMs);
        });
    }, delay);
    timer.unref?.();
  }
  return Object.freeze({
    start() {
      if (!stopped || running) return;
      stopped = false;
      schedule(0);
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  });
}
