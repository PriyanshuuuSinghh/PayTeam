import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSessionRevision } from "../api/sessionState.js";
import { createLatestRead } from "./latestRead.js";

import { subscribeAdminRead } from "./adminRefresh.js";
export { refreshAdminData } from "./adminRefresh.js";

export function useReadApi({ key, load, enabled = true, group, reuseInFlight = false, retainMs = 0 }) {
  const identity = JSON.stringify(key);
  const [reader] = useState(createLatestRead);
  const [result, setResult] = useState(null);
  const loadRef = useRef(load);
  const activeIdentity = useRef(null);
  const activeRevision = useRef(null);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const refresh = useCallback(() => {
    if (!enabled || activeIdentity.current !== identity) {
      return Promise.resolve({ aborted: true });
    }
    const revision = getSessionRevision();
    const replace = !reuseInFlight || activeRevision.current !== revision;
    activeRevision.current = revision;

    setResult((previous) => {
      if (previous?.identity === identity && previous.fetching) return previous;
      const reusable = previous?.identity === identity &&
        (!previous.retained || (previous.updatedAt && Date.now() - previous.updatedAt <= retainMs));
      return {
        ...(reusable ? previous : { identity }),
        retained: false,
        fetching: true,
      };
    });

    return reader
      .run(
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
      )
      .then((next) => (revision === getSessionRevision() ? next : { aborted: true }));
  }, [enabled, identity, reader, reuseInFlight, retainMs]);

  useEffect(() => {
    if (!enabled) {
      setResult(previous => retainMs > 0 && previous?.identity === identity &&
        previous.data !== undefined && !previous.error && previous.updatedAt
        ? { ...previous, fetching: false, retained: true }
        : null);
      return undefined;
    }
    activeIdentity.current = identity;
    void refresh();

    const unsubscribe = subscribeAdminRead(group, () => refresh());

    return () => {
      activeIdentity.current = null;
      activeRevision.current = null;
      reader.cancel();
      unsubscribe();
    };
  }, [enabled, identity, refresh, reader, group, retainMs]);

  const retry = useCallback(() => refresh(), [refresh]);

  const replaceData = useCallback(
    (data) => {
      if (activeIdentity.current !== identity) {
        // A financial access denial can invalidate a retained inactive route.
        if (data === undefined)
          setResult(previous => previous?.identity === identity ? null : previous);
        return;
      }
      reader.cancel();
      setResult({
        identity,
        data,
        error: undefined,
        updatedAt: data === undefined ? undefined : Date.now(),
        fetching: false,
      });
    },
    [identity, reader],
  );
  const current = enabled && result?.identity === identity &&
    (!result.retained || Date.now() - result.updatedAt <= retainMs) ? result : null;
  const data = current?.data;
  const error = current?.error;
  const fetching = enabled && (!current || current.fetching);

  const updatedAt = current?.updatedAt;
  return useMemo(() => ({
    data,
    error,
    loading: fetching && data === undefined,
    fetching,
    failed: Boolean(error),
    updatedAt,
    refresh: retry,
    replaceData,
  }), [data, error, fetching, updatedAt, retry, replaceData]);
}
