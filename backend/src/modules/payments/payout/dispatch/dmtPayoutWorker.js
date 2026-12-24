import { createMysqlPaymentRepository } from "../../mysqlPayment.repository.js";
import { configuredDmtPayoutPolicy } from "../transfer/dmtPayoutPolicy.js";
import {
  configuredDmtPayoutProvider,
  dispatchDmtPayout,
} from "./dmtPayoutExecution.js";

export function createDmtPayoutWorker({
  db,
  env = process.env,
  fetchImpl = globalThis.fetch,
  onError = console.error,
  intervalMs = 30000,
}) {
  const provider = configuredDmtPayoutProvider(env, fetchImpl);
  if (!provider) return null;
  const repository = createMysqlPaymentRepository(db);
  let timer = null;
  let work = null;
  let cursor = "0";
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
          const policy = configuredDmtPayoutPolicy(env, row.mode);
          if (!policy) continue;
          const payoutRepository = createMysqlPaymentRepository(db, {
            payoutPolicy: policy,
          });
          await dispatchDmtPayout(payoutRepository, provider, row.requestId, { recovery: true });
        } catch (error) {
          onError("DMT payout recovery failed", {
            payoutId: row.id,
            code: /^(?:PAYOUT_|DMT_|FINANCIAL_|ER_)[A-Z0-9_]{1,64}$/.test(error?.code)
              ? error.code : "RECOVERY_ERROR",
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
      await work;
    },
    sweep,
  });
}
