import { useCallback, useEffect, useRef, useState } from "react";
import { getSessionRevision } from "../api/sessionState.js";
import { createLatestRead } from "./latestRead.js";

const refreshEvent = "payteam:refresh-admin-data";

// Mutations notify only the currently mounted readers of the affected module.
export function refreshAdminData(...groups) {
  const reads = [];
  window.dispatchEvent(new CustomEvent(refreshEvent, {
    detail: { groups, reads },
  }));
  return Promise.all(reads);
}

export function useReadApi({
  key,
  load,
  enabled = true,
  intervalMs = 0,
  group,
}) {
  const identity = JSON.stringify(key);
  const [reader] = useState(createLatestRead);
  const [result, setResult] = useState(null);
  const loadRef = useRef(load);
  const activeIdentity = useRef(null);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const refresh = useCallback((replace = true) => {
    if (!enabled || activeIdentity.current !== identity) {
      return Promise.resolve({ aborted: true });
    }
    const revision = getSessionRevision();

    setResult((previous) => ({
      ...(previous?.identity === identity ? previous : { identity }),
      fetching: true,
    }));

    return reader.run(
      (signal) => loadRef.current({ signal }),
      (next) => {
        if (revision !== getSessionRevision()) return;

        setResult((previous) => {
          const restricted = [401, 403].includes(next.error?.response?.status);
          const last = previous?.identity === identity ? previous : {};
          const data = next.error ? (restricted ? undefined : last.data) : next.data;

          return {
            identity,
            data,
            error: next.error,
            updatedAt: next.error ? (restricted ? 0 : last.updatedAt) : Date.now(),
            fetching: false,
          };
        });
      },
      { replace },
    ).then((next) => revision === getSessionRevision() ? next : { aborted: true });
  }, [enabled, identity, reader]);

  useEffect(() => {
    if (!enabled) {
      setResult(null);
      return undefined;
    }
    activeIdentity.current = identity;
    void refresh();

    function onChange(event) {
      if (group && event.detail?.groups.includes(group)) {
        event.detail.reads.push(refresh());
      }
    }

    window.addEventListener(refreshEvent, onChange);
    const timer = intervalMs > 0 ? window.setInterval(() => {
      if (!document.hidden) void refresh(false);
    }, intervalMs) : null;

    return () => {
      activeIdentity.current = null;
      reader.cancel();
      window.removeEventListener(refreshEvent, onChange);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [enabled, identity, refresh, reader, group, intervalMs]);

  const retry = useCallback(() => refresh(), [refresh]);

  const replaceData = useCallback((data) => {
    if (activeIdentity.current !== identity) return;
    reader.cancel();
    setResult({
      identity,
      data,
      error: undefined,
      updatedAt: Date.now(),
      fetching: false,
    });
  }, [identity, reader]);
  const current = enabled && result?.identity === identity ? result : null;
  const data = current?.data;
  const error = current?.error;
  const fetching = enabled && (!current || current.fetching);

  return {
    data,
    error,
    loading: fetching && data === undefined,
    fetching,
    failed: Boolean(error),
    updatedAt: current?.updatedAt,
    refresh: retry,
    replaceData,
  };
}
