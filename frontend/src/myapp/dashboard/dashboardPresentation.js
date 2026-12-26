// Limit the initial grouping window; do not delay a fully resolved dashboard.
// Presentation only: the current read state remains the source of truth.
export const DASHBOARD_REVEAL_WINDOW_MS = 650;

export function dashboardPresentation({
  approved, denied = false, released = false,
  balancesPending = false, analyticsPending = false, servicesPending = false,
}) {
  if (!approved || denied) return {
    hold: false, balancesLoading: false, analyticsLoading: false, servicesLoading: false,
  };
  const hold = !released && (balancesPending || analyticsPending || servicesPending);
  return {
    hold,
    balancesLoading: hold || balancesPending,
    analyticsLoading: hold || analyticsPending,
    servicesLoading: hold || servicesPending,
  };
}
