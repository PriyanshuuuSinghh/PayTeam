import { configuredDmtStatusCheck } from "../providers/nixasoft/dmtNixasoftPayout.js";
import { createMysqlPaymentRepository } from "../../mysqlPayment.repository.js";
import { configuredDmtPayoutPolicy } from "../transfer/dmtPayoutPolicy.js";
import {
  configuredDmtPayoutProvider,
  dispatchDmtPayout,
  evidenceReference,
} from "./dmtPayoutExecution.js";

export function createDmtPayoutWorker({
  db,
  env = process.env,
  fetchImpl = globalThis.fetch,
  onError = console.error,
  intervalMs = 30000,
}) {
  const provider = configuredDmtPayoutProvider(env, fetchImpl);
  const checkStatus = configuredDmtStatusCheck(env, fetchImpl);
  if (!provider && !checkStatus) return null;
  const repository = createMysqlPaymentRepository(db);
  let timer = null;
  let work = null;
  let cursor = "0";
  const firstPage = { due: "1000-01-01 00:00:00", id: "0" };
  let page = firstPage;
  let checkTimer = null;
  let checking = null;
  async function checkDue() {
    if (!checkStatus) return;
    if (checking) return checking;
    checking = (async () => {
      const rows = await repository.listDueDmtChecks(page);
      page = rows.length === 50 ? rows.at(-1) : firstPage;
      for (const row of rows) {
        try {
          await repository.withDmtSubmissionLock(
            row.requestId,
            async (locked) => {
              const expected = await locked.claimDmtStatusCheck(row.requestId);
              if (!expected) return;
              const result = await checkStatus(expected);
              if (result)
                await locked.applyVerifiedPayoutOutcome(row.requestId, {
                  ...result,
                  evidenceReference: evidenceReference(result),
                });
            },
          );
        } catch {
          onError("DMT status check failed", {
            payoutId: row.id,
            code: "DMT_STATUS_ERROR",
          });
        }
      }
    })().finally(() => {
      checking = null;
    });
    return checking;
  }
  async function sweep() {
    if (work) return work;
    work = (async () => {
      const rows = await repository.listRecoverableDmtPayouts(cursor);
      // Advance even when an entire page needs review. Wrap after the last page.
      cursor = rows.at(-1)?.id ?? "0";
      for (const row of rows) {
        try {
          if (row.state === "SUBMITTING") {
            // An expired submission is never sent again, even if its mode changed.
            await repository.markPayoutSubmissionUnknown(row.requestId);
            continue;
          }
          if (!provider) continue;
          const policy = configuredDmtPayoutPolicy(env, row.mode);
          if (!policy) continue;
          const payoutRepository = createMysqlPaymentRepository(db, {
            payoutPolicy: policy,
          });
          await dispatchDmtPayout(payoutRepository, provider, row.requestId, {
            recovery: true,
          });
        } catch (error) {
          onError("DMT payout recovery failed", {
            payoutId: row.id,
            code: /^(?:PAYOUT_|DMT_|FINANCIAL_|ER_)[A-Z0-9_]{1,64}$/.test(
              error?.code,
            )
              ? error.code
              : "RECOVERY_ERROR",
          });
        }
      }
    })().finally(() => {
      work = null;
    });
    return work;
  }
  return Object.freeze({
    start() {
      if (!timer) {
        if (checkStatus) {
          const tick = () =>
            void checkDue().catch(() =>
              onError("DMT status sweep failed", { code: "DMT_STATUS_ERROR" }),
            );
          checkTimer = setInterval(tick, 2000);
          checkTimer.unref?.();
          tick();
        }
        timer = setInterval(() => {
          void sweep().catch(() =>
            onError("DMT payout sweep failed", { code: "RECOVERY_ERROR" }),
          );
        }, intervalMs);
        timer.unref?.();
        void sweep().catch(() =>
          onError("DMT payout sweep failed", { code: "RECOVERY_ERROR" }),
        );
      }
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      if (checkTimer) clearInterval(checkTimer);
      await Promise.all([work, checking]);
    },
    sweep,
    checkDue,
  });
}
