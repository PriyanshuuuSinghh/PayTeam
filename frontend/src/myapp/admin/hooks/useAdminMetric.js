import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

export function useAdminMetric(name, load, intervalMs, { params, refreshVersion } = {}) {
  const client = useQueryClient();
  const seen = useRef(refreshVersion);
  const key = ["admin-metric", name, params ?? null];
  const result = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => load(signal, params),
    staleTime: intervalMs,
    // Health and active review queues need live updates; historical metrics do not.
    refetchInterval: ["platform-health", "kyc-queue", "kyc-review-summary"].includes(name)
      ? intervalMs
      : false,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (seen.current === refreshVersion) return;
    seen.current = refreshVersion;
    void client.invalidateQueries({ queryKey: ["admin-metric", name, params ?? null], exact: true });
  }, [client, name, params, refreshVersion]);
  const restricted = [401, 403].includes(result.error?.response?.status);
  const updatedAt = restricted ? 0 : result.dataUpdatedAt;
  return {
    data: restricted ? undefined : result.data,
    loading: result.isPending,
    fetching: result.isFetching,
    failed: result.isError,
    stale: Boolean(updatedAt) && (result.isStale || result.isError),
    at: updatedAt ? new Date(updatedAt) : null,
    retry: () => result.refetch({ cancelRefetch: false }),
  };
}
