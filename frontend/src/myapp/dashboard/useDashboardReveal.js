import { useEffect, useState } from "react";
import { dashboardPresentation, startDashboardRevealDeadline } from "./dashboardPresentation.js";

// The layout owns one bounded cold reveal per approved dashboard visit. Its
// released state stays latched through ordinary refreshes and re-renders.
export function useDashboardReveal({ enabled, scope, summary }) {
  const active = enabled && !summary.denied;
  const [releasedScope, setReleasedScope] = useState(null);
  const released = active && releasedScope === scope;
  const { hold } = dashboardPresentation({
    ...summary, approved: active, released,
  });

  useEffect(() => {
    if (!active) {
      setReleasedScope(null);
      return;
    }
    return startDashboardRevealDeadline(() => setReleasedScope(scope));
  }, [active, scope]);

  useEffect(() => {
    if (active && !hold) setReleasedScope(scope);
  }, [active, hold, scope]);

  return active && !hold;
}
