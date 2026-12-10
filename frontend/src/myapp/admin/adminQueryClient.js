import { QueryClient } from "@tanstack/react-query";

export function createAdminQueryClient({ maxInactive = 75 } = {}) {
  const client = new QueryClient({ defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 120_000,
      retry: false,
      networkMode: "always",
      refetchOnReconnect: true,
      refetchOnWindowFocus: false,
    },
    mutations: { retry: false },
  } });
  const cache = client.getQueryCache();
  cache.subscribe(({ type }) => {
    if (type !== "observerRemoved" && type !== "updated") return;
    const inactive = cache.getAll().filter(query => !query.getObserversCount() && query.state.fetchStatus === "idle");
    if (inactive.length <= maxInactive) return;
    inactive.sort((a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt);
    for (const query of inactive.slice(0, inactive.length - maxInactive)) cache.remove(query);
  });
  return client;
}

export async function refreshAdminQueries(client, filters, options) {
  // A read started before the write may finish afterward, including a first read without cached data.
  await client.cancelQueries(filters);
  return client.invalidateQueries(filters, options);
}
