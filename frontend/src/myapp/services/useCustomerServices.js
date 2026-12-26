import { createContext, createElement, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import api from "../../api/axios";
import { getSessionRevision, getSessionTag } from "../../api/sessionState.js";
import { createServiceAvailabilityReader, idleAvailability } from "./serviceAvailabilityReader.js";

const AvailabilityContext = createContext(null);
const subscribeDisabled = () => () => {};
const getDisabled = () => idleAvailability;
const getDisabledFlags = () => idleAvailability.flags;
const noRefresh = () => Promise.resolve();

export function CustomerServiceAvailabilityProvider({ approved, sessionTag, userId, prefetch = false, children }) {
  const revision = getSessionRevision();
  const reader = useMemo(() => createServiceAvailabilityReader({
    isCurrent: () => Boolean(approved && userId && sessionTag && getSessionTag() === sessionTag && getSessionRevision() === revision),
    load: async signal => {
      const { data } = await api.get("/payments/customer/services", { signal });
      return data.data;
    },
  }), [approved, sessionTag, userId, revision]);

  useEffect(() => {
    const focus = () => { void reader.refreshObserved(); };
    // A denial invalidates any cached payment links. The next foreground read
    // or explicit retry rechecks eligibility; never loop on an authorization error.
    const denied = () => reader.invalidate("error");
    window.addEventListener("focus", focus);
    window.addEventListener("online", focus);
    window.addEventListener("payteam:customer-activity-denied", denied);
    window.addEventListener("payteam:session-check", denied);
    return () => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("online", focus);
      window.removeEventListener("payteam:customer-activity-denied", denied);
      window.removeEventListener("payteam:session-check", denied);
      reader.invalidate();
    };
  }, [reader]);

  // Start the same shared read while the dashboard/wallet route loads, in
  // parallel with its financial overview. Route subscribers reuse this request.
  useEffect(() => {
    if (prefetch && approved) void reader.refresh();
  }, [prefetch, approved, reader]);

  return createElement(AvailabilityContext.Provider, { value: reader }, children);
}

export function useCustomerServiceAvailability(enabled) {
  const reader = useContext(AvailabilityContext);
  const active = enabled && reader;
  const snapshot = useSyncExternalStore(active ? reader.subscribe : subscribeDisabled, active ? reader.getSnapshot : getDisabled, getDisabled);
  return { ...snapshot, refresh: active ? reader.refresh : noRefresh };
}

// Existing dashboard, wallet and workspace search consume the same booleans.
export function useCustomerServices(enabled) {
  const reader = useContext(AvailabilityContext);
  const active = enabled && reader;
  return useSyncExternalStore(
    active ? reader.subscribe : subscribeDisabled,
    active ? () => reader.getSnapshot().flags : getDisabledFlags,
    getDisabledFlags,
  );
}
