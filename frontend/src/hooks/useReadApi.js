import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSessionRevision, getSessionTag } from "../api/sessionState.js";
import { createLatestRead } from "./latestRead.js";
import { sharedReadCache } from "./readCache.js";

import { subscribeAdminRead } from "./adminRefresh.js";
export { refreshAdminData } from "./adminRefresh.js";

export function useReadApi({ key, load, enabled = true, group, reuseInFlight = false, retainMs = 0, cacheMs = 0 }) {
  const identity = JSON.stringify(key);
  const revision = getSessionRevision();
  const cacheKey = cacheMs > 0 && getSessionTag() ? JSON.stringify([revision, identity]) : null;
  const [reader] = useState(createLatestRead);
  const [result, setResult] = useState(null);
  const loadRef = useRef(load);
  const activeIdentity = useRef(null);
  const activeRevision = useRef(null);
  const activeGeneration = useRef(null);
  const lastRecovery = useRef(0);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const refresh = useCallback(() => {
    if (!enabled || activeIdentity.current !== identity || revision !== getSessionRevision()) {
      return Promise.resolve({ aborted: true });
    }
    const version = sharedReadCache.version();
    const replace = !reuseInFlight || activeRevision.current !== revision || activeGeneration.current !== version;
    activeRevision.current = revision;
    activeGeneration.current = version;

    setResult((previous) => {
      if (previous?.identity === identity && previous.revision === revision && previous.fetching) return previous;
      const reusable = previous?.identity === identity && previous.revision === revision &&
        (!previous.retained || (previous.generation === version && previous.updatedAt && Date.now() - previous.updatedAt <= retainMs));
      const cached = cacheKey && sharedReadCache.peek(cacheKey, cacheMs);
      const snapshot = reusable ? previous : cached;
      return {
        ...(reusable ? previous : { identity, revision, ...(cached || {}) }),
        generation: version,
        retained: false,
        // Keep the snapshot's origin while its background request is running.
        // This lets the dashboard avoid reopening a cold reveal after navigation.
        fromRetained: Boolean(snapshot?.data !== undefined &&
          (snapshot.retained || snapshot.fromRetained || (!reusable && cached))),
        fetching: true,
      };
    });

    return reader
      .run(
        (signal) => cacheKey
          ? sharedReadCache.read(cacheKey, sharedSignal => loadRef.current({ signal: sharedSignal }), signal, { share: reuseInFlight })
          : loadRef.current({ signal }),
        (next) => {
          if (revision !== getSessionRevision()) return;

          setResult((previous) => {
            const restricted = [401, 403].includes(next.error?.response?.status);
            const last = previous?.identity === identity && previous.revision === revision ? previous : {};
            const data = next.error ? (restricted ? undefined : last.data) : next.data;

            return {
              identity,
              revision,
              generation: version,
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
  }, [enabled, identity, reader, reuseInFlight, retainMs, cacheKey, cacheMs, revision]);

  useEffect(() => {
    if (!enabled) {
      setResult(previous => retainMs > 0 && previous?.identity === identity && previous.revision === revision &&
        previous.generation === sharedReadCache.version() &&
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
      activeGeneration.current = null;
      reader.cancel();
      unsubscribe();
    };
  }, [enabled, identity, refresh, reader, group, retainMs, revision]);

  const retry = useCallback(() => refresh(), [refresh]);

  const replaceData = useCallback(
    (data) => {
      if (cacheKey) sharedReadCache.remove(cacheKey);
      if (activeIdentity.current !== identity) {
        // A financial access denial can invalidate a retained inactive route.
        if (data === undefined)
          setResult(previous => previous?.identity === identity ? null : previous);
        return;
      }
      reader.cancel();
      setResult({
        identity,
        revision,
        generation: sharedReadCache.version(),
        data,
        error: undefined,
        updatedAt: data === undefined ? undefined : Date.now(),
        fetching: false,
      });
    },
    [identity, reader, revision, cacheKey],
  );
  const matching = enabled && result?.identity === identity && result.revision === revision &&
    (!result.retained || (result.generation === sharedReadCache.version() && Date.now() - result.updatedAt <= retainMs));
  const cached = !matching && enabled && cacheKey && sharedReadCache.peek(cacheKey, cacheMs);
  const current = matching ? result : cached ? { ...cached, fetching: true } : null;
  const data = current?.data;
  const error = current?.error;
  const fetching = enabled && (!current || current.fetching);

  const updatedAt = current?.updatedAt;
  const retainedSnapshot = Boolean(data !== undefined &&
    (current?.retained || current?.fromRetained || cached));
  // Revalidate stale or failed cache-enabled reads on reconnect/focus. This
  // never retries mutations, authorization denials, or pending requests.
  useEffect(() => {
    if (!enabled || !cacheKey) return;
    const recover = () => {
      const now = Date.now();
      if (document.visibilityState !== "visible" || fetching ||
          [401, 403].includes(error?.response?.status) ||
          now - lastRecovery.current < 10_000 ||
          (!error && updatedAt && now - updatedAt < cacheMs)) return;
      lastRecovery.current = now;
      void refresh();
    };
    window.addEventListener("online", recover);
    window.addEventListener("focus", recover);
    return () => {
      window.removeEventListener("online", recover);
      window.removeEventListener("focus", recover);
    };
  }, [enabled, cacheKey, cacheMs, fetching, error, updatedAt, refresh]);
  return useMemo(() => ({
    data,
    error,
    loading: fetching && data === undefined,
    fetching,
    failed: Boolean(error),
    updatedAt,
    retainedSnapshot,
    refresh: retry,
    replaceData,
  }), [data, error, fetching, updatedAt, retainedSnapshot, retry, replaceData]);
}
