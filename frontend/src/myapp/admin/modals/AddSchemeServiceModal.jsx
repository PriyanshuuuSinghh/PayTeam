import { useEffect, useRef, useState } from "react";
import { useReadApi, refreshAdminData } from "../../../hooks/useReadApi.js";
import { getSessionTag } from "../../../api/sessionState.js";
import { useBlocker } from "react-router-dom";
import FormDialog from "../../../components/workspace/FormDialog";
import {
  assignSchemeService,
  readSchemeManager,
  schemeManagerError,
} from "../services/schemeManagerApi";
import {
  assignmentOutcomeUnknown,
  integrationLabel,
  serviceOptionsPath,
} from "../services/serviceCatalogueOptions";

export default function AddSchemeServiceModal({ schemeId, onClose, onAdded, returnFocusRef }) {
  const pending = useRef(false);
  const alert = useRef(null);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({ search: "", offset: 0 });
  const [selection, setSelection] = useState(null);
  const [retry, setRetry] = useState(null);
  const [error, setError] = useState("");
  const path = serviceOptionsPath(schemeId, filters);
  const resource = useReadApi({
    key: ["service-options", path],
    load: ({ signal }) => readSchemeManager(path, signal),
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
    retry || (!resource.failed && !resource.fetching && !searchPending && chosen),
  );

  useEffect(() => {
    if (!searchPending) return;
    const timer = setTimeout(() => setFilters({ search: search.trim(), offset: 0 }), 250);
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
      const result = await assignSchemeService(schemeId, option.id);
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
      if ([404, 409].includes(failure.response?.status)) void resource.refresh();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <FormDialog title="Add Service" returnFocusRef={returnFocusRef} close={dismiss}>
      <form className="scheme-manager__surface scheme-service-modal" onSubmit={submit}>
        <h2 className="text-lg font-semibold">Add Service</h2>
        <p className="scheme-manager__muted text-sm">
          Adding a service links it to the draft as inactive.
        </p>
        <label className="scheme-field">
          Search services
          <input
            type="search"
            autoFocus
            maxLength={80}
            placeholder="Service name or code"
            value={search}
            readOnly={busy || Boolean(retry)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "Escape") event.preventDefault();
              if (event.key === "Escape") dismiss();
            }}
            onChange={(event) => {
              setSearch(event.target.value);
              setSelection(null);
              setError("");
            }}
          />
        </label>
        {resource.failed ? (
          <div className="scheme-feedback scheme-feedback--error" role="alert">
            <p>{schemeManagerError(resource.error)}</p>
            <button
              type="button"
              className="mt-1 underline"
              disabled={busy}
              onClick={() => resource.refresh()}
            >
              Retry catalogue
            </button>
          </div>
        ) : searchPending || resource.loading ? (
          <p role="status">Loading services…</p>
        ) : items.length === 0 ? (
          <p className="scheme-manager__muted text-sm" role="status">
            No matching services.
          </p>
        ) : (
          <fieldset className="scheme-service-options" disabled={busy || Boolean(retry)}>
            <legend className="sr-only">Select a catalogue service</legend>
            {items.map((item) => (
              <label key={item.id} className="scheme-service-option">
                <input
                  type="radio"
                  name="service"
                  value={item.id}
                  checked={selection === item.id}
                  disabled={!item.canAssign || Boolean(item.assignedUuid)}
                  onChange={() => {
                    setSelection(item.id);
                    setError("");
                  }}
                />
                <span>
                  <strong>{item.name}</strong>
                  <small className="scheme-manager__muted">
                    {item.integration?.gatewayCode ? `${item.integration.gatewayCode} · ` : ""}
                    {integrationLabel(item.integration)}
                  </small>
                  {item.canPrepareCatalogue ? (
                    <small className="scheme-manager__muted">
                      Catalogue prepared automatically when added
                    </small>
                  ) : (
                    item.catalogueStatus !== 1 && (
                      <small className="scheme-manager__muted">Catalogue inactive</small>
                    )
                  )}
                </span>
                {item.assignedUuid && (
                  <span className="scheme-state scheme-state--configured">Assigned</span>
                )}
              </label>
            ))}
          </fieldset>
        )}
        {!searchPending &&
          !resource.failed &&
          page &&
          (page.offset > 0 || page.total > page.limit) && (
            <div className="scheme-form__actions">
              <button
                type="button"
                className="scheme-button scheme-button--secondary"
                disabled={busy || Boolean(retry) || page.offset === 0}
                onClick={() => changePage(Math.max(0, page.offset - page.limit))}
              >
                Previous
              </button>
              <button
                type="button"
                className="scheme-button scheme-button--secondary"
                disabled={busy || Boolean(retry) || page.offset + page.limit >= page.total}
                onClick={() => changePage(page.offset + page.limit)}
              >
                Next
              </button>
            </div>
          )}
        {error && (
          <p
            tabIndex={-1}
            ref={alert}
            className="scheme-feedback scheme-feedback--error"
            role="alert"
          >
            {error}
          </p>
        )}
        {busy && (
          <p className="scheme-manager__muted text-sm" role="status">
            Adding service…
          </p>
        )}
        <div className="scheme-form__actions">
          <button
            type="button"
            className="scheme-button scheme-button--secondary"
            disabled={busy}
            onClick={dismiss}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="scheme-button scheme-button--primary"
            disabled={busy || !canSubmit}
          >
            {retry ? "Retry assignment" : "Add Service"}
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
