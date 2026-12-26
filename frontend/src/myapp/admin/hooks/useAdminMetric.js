import { useReadApi } from "../../../hooks/useReadApi.js";

export function useAdminMetric(name, load, { params, refreshVersion, reuseInFlight = false, enabled = true } = {}) {
  const result = useReadApi({
    cacheMs: 15000,
    key: [name, params ?? null, refreshVersion ?? null],
    load: ({ signal }) => load(signal, params),
    group: "metric:" + name,
    reuseInFlight,
    enabled,
  });

  return {
    data: result.data,
    loading: result.loading,
    fetching: result.fetching,
    failed: result.failed,
    error: result.error,
    stale: Boolean(result.updatedAt) && result.failed,
    at: result.updatedAt ? new Date(result.updatedAt) : null,
    retry: result.refresh,
  };
}
