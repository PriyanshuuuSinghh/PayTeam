import { useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import { activateScheme, deactivateScheme, getSchemes } from "../schemeApi.js";
import { SCHEME_PAGE_SIZE } from "../schemeConfig.js";
import { schemeManagerError } from "../utils/schemeErrors.js";
import { useSchemeRead } from "./useSchemeRead.js";

export function useSchemes() {
  const [params, setParams] = useSearchParams();
  const [feedback, setFeedback] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const pendingStatus = useRef(false);
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const search = params.get("search") || "";
  const status = ["active", "inactive"].includes(params.get("status"))
    ? params.get("status")
    : "all";
  const schemes = useSchemeRead(["list", offset, status, search], (signal) =>
    getSchemes({ limit: SCHEME_PAGE_SIZE, offset, status, search }, signal),
  );

  function updateFilter(key, value) {
    const next = new URLSearchParams(params);
    if (value && value !== "all" && value !== "0") next.set(key, value);
    else next.delete(key);
    if (key !== "offset") next.delete("offset");
    setParams(next);
  }

  async function toggleStatus() {
    if (!confirm || pendingStatus.current) return;
    pendingStatus.current = true;
    const nextActive = confirm.status !== 1;
    setBusyId(confirm.id);
    setFeedback(null);
    try {
      await (nextActive
        ? activateScheme(confirm.id)
        : deactivateScheme(confirm.id));
      await refreshAdminData("schemes", "scheme-assignments");
      setConfirm(null);
      setFeedback({
        message: `${confirm.name} is now ${nextActive ? "active" : "inactive"}.`,
      });
    } catch (error) {
      setConfirm(null);
      setFeedback({ error: true, message: schemeManagerError(error) });
    } finally {
      pendingStatus.current = false;
      setBusyId(null);
    }
  }

  return {
    params,
    setParams,
    search,
    status,
    schemes,
    updateFilter,
    feedback,
    clearFeedback: () => setFeedback(null),
    confirm,
    setConfirm,
    busyId,
    toggleStatus,
  };
}
