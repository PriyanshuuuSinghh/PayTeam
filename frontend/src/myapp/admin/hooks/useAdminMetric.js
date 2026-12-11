import { useReadApi } from "../../../hooks/useReadApi.js";

const liveMetrics = ["platform-health", "kyc-queue", "kyc-review-summary"];

export function useAdminMetric(name, load, intervalMs, { params, refreshVersion } = {}) {
  const result = useReadApi({
    key: [name, params ?? null, refreshVersion ?? null],
    load: ({ signal }) => load(signal, params),
    intervalMs: liveMetrics.includes(name) ? intervalMs : 0,
    group: "metric:" + name,
  });

  return {
    data: result.data,
    loading: result.loading,
    fetching: result.fetching,
    failed: result.failed,
    stale: Boolean(result.updatedAt) && result.failed,
    at: result.updatedAt ? new Date(result.updatedAt) : null,
    retry: result.refresh,
  };
}
