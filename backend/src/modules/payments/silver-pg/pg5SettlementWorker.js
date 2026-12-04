// Runs only in the PayTeam API process. No customer session or browser is needed.
// Each refresh and release reuses the repository's transactional/owner-scoped lifecycle.
export function createPg5SettlementWorker({ repository, service, intervalMs = 30000, onError = console.error }) {
  if (!Number.isInteger(intervalMs) || intervalMs < 10) throw new Error("Invalid PG5 worker interval");
  const cursors = { verify: "0", release: "0" };
  let stopped = true, timer, running = null;
  function report(kind, error) {
    const code = typeof error?.code === "string" && /^(?:PG5_|PG3_|ER_)[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : "PG5_JOB_ERROR";
    try { onError("[PayTeam pay-in settlement worker]", { kind, code }); } catch { /* reporting must not stop processing */ }
  }
  async function batch(kind) {
    let rows;
    try { rows = await repository.listProviderSettlementJobs(kind, cursors[kind]); }
    catch (error) { report(kind, error); return; }
    if (!rows.length) { cursors[kind] = "0"; return; }
    for (const row of rows) {
      if (stopped) return;
      cursors[kind] = row.id;
      try {
        if (kind === "release") await repository.releaseProviderT1({ requestId: row.requestId });
        else await service.refresh({ userId: row.userId, requestId: row.requestId });
      } catch (error) { report(kind, error); }
    }
    if (rows.length < 10) cursors[kind] = "0";
  }
  async function sweep() {
    // Due settlements are processed first; provider outages cannot block their release indefinitely.
    await batch("release");
    if (!stopped) await batch("verify");
  }
  function schedule(delay) {
    timer = setTimeout(() => {
      if (stopped) return;
      running = sweep().catch(error => report("sweep", error)).finally(() => {
        running = null;
        if (!stopped) schedule(intervalMs);
      });
    }, delay);
    timer.unref?.();
  }
  return Object.freeze({
    start() {
      if (!stopped || running) return;
      stopped = false; schedule(0);
    },
    async stop() {
      stopped = true; clearTimeout(timer);
      await running;
    },
  });
}
