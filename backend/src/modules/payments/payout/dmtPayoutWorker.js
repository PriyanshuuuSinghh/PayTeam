import { createMysqlPaymentRepository } from "../mysqlPayment.repository.js";
import { configuredDmtPayoutPolicy } from "./dmtPayoutPolicy.js";
import {
  configuredDmtPayoutProvider,
  dispatchDmtPayout,
} from "./dmtPayoutExecution.js";

export function createDmtPayoutWorker({
  db,
  env = process.env,
  onError = console.error,
  intervalMs = 30000,
}) {
  const provider = configuredDmtPayoutProvider(env);
  if (!provider) return null;
  const repository = createMysqlPaymentRepository(db);
  let timer = null;
  let work = null;
  async function sweep() {
    if (work) return work;
    work = (async () => {
      for (const row of await repository.listRecoverableDmtPayouts()) {
        try {
          const policy = configuredDmtPayoutPolicy(env, row.mode);
          if (!policy) continue;
          const payoutRepository = createMysqlPaymentRepository(db, {
            payoutPolicy: policy,
          });
          if (row.state === "SUBMITTING")
            await payoutRepository.markPayoutSubmissionUnknown(row.requestId);
          else
            await dispatchDmtPayout(payoutRepository, provider, row.requestId);
        } catch (error) {
          onError("DMT payout recovery failed", {
            requestId: row.requestId,
            code: error?.code || "RECOVERY_ERROR",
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
          void sweep().catch((error) =>
            onError("DMT payout sweep failed", error),
          );
        }, intervalMs);
        timer.unref?.();
        void sweep().catch((error) =>
          onError("DMT payout sweep failed", error),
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
