import { useEffect, useRef, useState } from "react";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { useAuth } from "../../auth/useAuth.js";
import { readOperations } from "./operationsApi";
import { errorText } from "./model";

export function useOperations(
  path,
  query,
  isAdmin = true,
  enabled = true,
  refreshKey = 0,
) {
  const { sessionTag } = useAuth();
  return useReadApi({
    key: ["operations", sessionTag, isAdmin, path, query, refreshKey],
    enabled,
    load: ({ signal }) => readOperations(path, query, signal, isAdmin),
  });
}
export function useMutation() {
  const lock = useRef(false),
    mounted = useRef(true);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function run(work, success) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await work();
      if (mounted.current) success?.(result);
    } catch (failure) {
      if (mounted.current) setError(errorText(failure));
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { busy, error, run, clear: () => setError("") };
}
