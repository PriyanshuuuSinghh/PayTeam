import { useEffect, useRef, useState } from "react";
import { createMetricPoller } from "./metricPolling";

export function useDashboardMetric(load, intervalMs, { params, refreshVersion, onComplete, invalidateOn } = {}) {
  const [result, setResult] = useState(null);
  const [request, setRequest] = useState(null);
  const refreshRef = useRef(null);
  const seenVersion = useRef(refreshVersion);
  const requestVersion = useRef(refreshVersion);

  useEffect(() => {
    let started = false;
    const { refresh, dispose } = createMetricPoller({
      intervalMs,
      isHidden: () => document.hidden,
      load: (signal) => {
        started = true;
        setRequest({ params });
        requestVersion.current = seenVersion.current;
        return load(signal, params);
      },
      onStale: () => setResult((previous) =>
        previous?.params === params && !previous?.stale ? { ...previous, stale: true } : previous),
      onSuccess: (data, at) => {
        setRequest(null);
        setResult({ params, data, at, failed: false, stale: false });
        onComplete?.(at, requestVersion.current);
      },
      onError: () => {
        setRequest(null);
        setResult((previous) => {
          const last = previous?.params === params ? previous : null;
          return { ...last, params, failed: true, stale: Boolean(last?.at) };
        });
        onComplete?.(undefined, requestVersion.current);
      },
    });

    const polling = Number.isFinite(intervalMs) && intervalMs > 0;
    const onVisible = () => {
      if (!document.hidden && (polling || !started)) refresh();
    };
    const invalidate = () => refresh(true);
    refreshRef.current = invalidate;
    const timer = polling ? window.setInterval(refresh, intervalMs) : null;
    document.addEventListener("visibilitychange", onVisible);
    if (invalidateOn) window.addEventListener(invalidateOn, invalidate);
    refresh();
    return () => {
      dispose();
      refreshRef.current = null;
      if (timer !== null) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      if (invalidateOn) window.removeEventListener(invalidateOn, invalidate);
    };
  }, [load, intervalMs, params, onComplete, invalidateOn]);

  useEffect(() => {
    if (seenVersion.current === refreshVersion) return;
    seenVersion.current = refreshVersion;
    refreshRef.current?.();
  }, [refreshVersion]);

  const current = result?.params === params ? result : null;
  return {
    ...current,
    loading: !current,
    fetching: !current || (request !== null && request.params === params),
    retry: () => refreshRef.current?.(),
  };
}
