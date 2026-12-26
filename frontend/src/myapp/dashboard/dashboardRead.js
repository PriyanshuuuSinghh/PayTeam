// Only idempotent dashboard GETs use this policy. Never wrap a payment mutation.
export function isRetryableDashboardError(error) {
  if (error?.code === "ERR_CANCELED" || error?.name === "AbortError") return false;
  const status = error?.response?.status;
  if (status !== undefined) return [408, 500, 502, 503, 504].includes(status);
  return error?.isAxiosError === true &&
    ["ERR_NETWORK", "ECONNABORTED", "ETIMEDOUT"].includes(error.code);
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

export async function retryDashboardRead(load, signal, pause = wait) {
  if (signal?.aborted) throw signal.reason;
  try {
    return await load();
  } catch (error) {
    if (signal?.aborted || !isRetryableDashboardError(error)) throw error;
    // One short, jittered retry; no endless retries or auth-error retries.
    await pause(120 + Math.floor(Math.random() * 130), signal);
    if (signal?.aborted) throw signal.reason;
    return load();
  }
}

export function dashboardReadDenied(result) {
  return [401, 403].includes(result?.error?.response?.status);
}

export function combineDashboardReads(balances, analytics) {
  const denied = dashboardReadDenied(balances) || dashboardReadDenied(analytics);
  const { balance, settlementBalance } = balances.data ?? {};
  const data = denied ? undefined : {
    ...(analytics.data ?? {}),
    balance: balance ?? null,
    settlementBalance: settlementBalance ?? null,
  };
  return {
    data,
    denied,
    retainedSnapshot: !denied && Boolean(
      (balances.data !== undefined && balances.retainedSnapshot) ||
      (analytics.data !== undefined && analytics.retainedSnapshot)
    ),
    balancesPending: !denied && balances.fetching && balances.data === undefined,
    analyticsPending: !denied && analytics.fetching && analytics.data === undefined,
    balancesStale: !denied && Boolean(balances.data && balances.failed),
    analyticsStale: !denied && Boolean(analytics.data && analytics.failed),
    failed: denied || balances.failed || analytics.failed || Boolean(analytics.data?.partial),
    fetching: !denied && (balances.fetching || analytics.fetching),
    // Mixed snapshots must not claim the newest section's confirmation time.
    updatedAt: denied ? undefined : [balances.updatedAt, analytics.updatedAt]
      .filter(Number.isFinite).reduce((oldest, value) => oldest == null ? value : Math.min(oldest, value), undefined),
  };
}
