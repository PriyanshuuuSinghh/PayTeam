// Bound the cold financial reveal from the moment its reads become enabled.
// Presentation only: the current read state remains the source of truth.
export const DASHBOARD_REVEAL_WINDOW_MS = 1000;

export function dashboardPresentation({
  approved, denied = false, released = false, retainedSnapshot = false,
  balancesPending = false, analyticsPending = false, servicesPending = false,
}) {
  if (!approved || denied) return {
    hold: false, balancesLoading: false, analyticsLoading: false, servicesLoading: false,
  };
  const hold = !released && !retainedSnapshot && (balancesPending || analyticsPending);
  return {
    hold,
    balancesLoading: hold || balancesPending,
    analyticsLoading: hold || analyticsPending,
    servicesLoading: servicesPending,
  };
}

// Start once per approved dashboard visit. Sibling completion and service
// checks cannot restart the deadline.
export function startDashboardRevealDeadline(release, schedule = setTimeout, cancel = clearTimeout) {
  const timer = schedule(release, DASHBOARD_REVEAL_WINDOW_MS);
  return () => cancel(timer);
}
