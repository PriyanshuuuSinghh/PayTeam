import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router-dom";
import { getSessionTag } from "../../../api/sessionState.js";
import { useReadApi, refreshAdminData } from "../../../hooks/useReadApi.js";
import { addSchemeService, getSchemeServiceOptions } from "../schemeApi.js";
import { assignmentOutcomeUnknown } from "../utils/serviceCatalogueOptions.js";
import { schemeManagerError } from "../utils/schemeErrors.js";

export function useSchemeServiceOptions({ schemeId, onClose, onAdded }) {
  const pending = useRef(false);
  const alert = useRef(null);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({ search: "", offset: 0 });
  const [selection, setSelection] = useState(null);
  const [retry, setRetry] = useState(null);
  const [error, setError] = useState("");
  const resource = useReadApi({
    key: ["service-options", schemeId, filters.offset, filters.search],
    load: ({ signal }) => getSchemeServiceOptions(schemeId, filters, signal),
    group: "schemes",
  });
  const reconcileAssignment = () => refreshAdminData("schemes");
  const [busy, setBusy] = useState(false);
  const [credential] = useState(getSessionTag);
  const blocker = useBlocker(() => pending.current);
  const searchPending = search.trim() !== filters.search;
  const items = resource.data?.items ?? [];
  const page = resource.data?.pagination;
  const chosen = items.find(
    (item) => item.id === selection && item.canAssign && !item.assignedUuid,
  );
  const canSubmit = Boolean(
    retry ||
    (!resource.failed && !resource.fetching && !searchPending && chosen),
  );

  useEffect(() => {
    if (!searchPending) return;
    const timer = setTimeout(
      () => setFilters({ search: search.trim(), offset: 0 }),
      250,
    );
    return () => clearTimeout(timer);
  }, [search, searchPending]);

  useEffect(() => {
    if (blocker.state === "blocked") blocker.reset();
  }, [blocker]);

  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);

  function changePage(offset) {
    setSelection(null);
    setError("");
    setFilters({ ...filters, offset });
  }

  function dismiss() {
    if (pending.current) return;
    if (retry) void reconcileAssignment();
    onClose();
  }

  async function submit(event) {
    event.preventDefault();
    if (pending.current || !canSubmit) return;
    const option = retry ?? chosen;
    pending.current = true;
    setBusy(true);
    setError("");

    try {
      const result = await addSchemeService(schemeId, option.id);
      if (getSessionTag() !== credential) return;
      await reconcileAssignment();
      if (getSessionTag() === credential) onAdded(result);
    } catch (failure) {
      const unknown = assignmentOutcomeUnknown(failure);
      setRetry(unknown ? option : null);
      setError(
        unknown
          ? "Assignment could not be confirmed. Retry to check the same service."
          : schemeManagerError(failure),
      );
      if ([404, 409].includes(failure.response?.status))
        void resource.refresh();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return {
    alert,
    search,
    setSearch,
    selection,
    setSelection,
    retry,
    error,
    setError,
    resource,
    busy,
    searchPending,
    items,
    page,
    canSubmit,
    changePage,
    dismiss,
    submit,
  };
}
