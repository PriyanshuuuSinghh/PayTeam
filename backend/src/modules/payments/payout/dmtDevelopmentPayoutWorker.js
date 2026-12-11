export function createDmtDevelopmentPayoutWorker(service) {
  let timer;
  let work;

  function sweep() {
    if (!work) {
      work = service.sweep()
        .catch((error) => console.error("DMT development payout recovery failed", error?.code || "RECOVERY_ERROR"))
        .finally(() => { work = null; });
    }
  }

  return Object.freeze({
    start() {
      if (timer) return;
      sweep();
      timer = setInterval(sweep, 30000);
      timer.unref?.();
    },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await work;
    },
  });
}
