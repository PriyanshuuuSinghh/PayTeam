import { createBbpsOrdersRepository } from "./bbpsOrders.repository.js";
import { createBbpsPaymentService } from "./bbpsPayment.service.js";
import { createInspayClient } from "./inspay.client.js";

// No dispatch capability is called by this worker. DB due claims coordinate
// refreshes across multiple processes; the bounded sweep never retries payments.
export function createBbpsStatusWorker({
  db,
  env = process.env,
  repository = createBbpsOrdersRepository({ db }),
  client = createInspayClient({ env }),
  onError = console.error,
  intervalMs = 30000,
} = {}) {
  if (env.BBPS_STATUS_ENABLED !== "true") return null;
  if (!env.INSPAY_USERNAME?.trim() || !env.INSPAY_TOKEN?.trim())
    throw new Error(
      "Configure Inspay credentials before enabling BBPS order reconciliation",
    );
  const service = createBbpsPaymentService({ repository, client, env });
  let timer, work;
  function sweep() {
    if (work) return work;
    work = (async () => {
      for (const order of await repository.dueOrders()) {
        try {
          await service.reconcile(order);
        } catch {
          onError("BBPS order status reconciliation failed");
        }
      }
    })().finally(() => {
      work = undefined;
    });
    return work;
  }
  function run() {
    void sweep().catch(() => onError("BBPS order status sweep failed"));
  }
  return Object.freeze({
    sweep,
    start() {
      if (timer) return;
      timer = setInterval(run, intervalMs);
      timer.unref?.();
      run();
    },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await work?.catch(() => {});
    },
  });
}
