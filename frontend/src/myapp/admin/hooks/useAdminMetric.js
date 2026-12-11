import { useReadApi } from "../../../hooks/useReadApi.js";

export function useAdminMetric(name, load, _intervalMs, { params, refreshVersion } = {}) {
  const result = useReadApi({
    key: [name, params ?? null, refreshVersion ?? null],
    load: ({ signal }) => load(signal, params),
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
