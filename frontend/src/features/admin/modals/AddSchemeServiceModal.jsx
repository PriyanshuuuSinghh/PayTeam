import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "react-router-dom";
import FormDialog from "../../../components/workspace/FormDialog";
import { refreshAdminQueries } from "../adminQueryClient";
import { assignSchemeService, readSchemeManager, schemeManagerError } from "../services/schemeManagerApi";
import { affectsServiceAssignment, schemeReadKey } from "../services/schemeQueryKeys";
import { assignmentOutcomeUnknown, integrationLabel, serviceOptionsPath } from "../services/serviceCatalogueOptions";

export default function AddSchemeServiceModal({ schemeId, onClose, onAdded, returnFocusRef }) {
  const client = useQueryClient();
  const pending = useRef(false);
  const alert = useRef(null);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({ search: "", offset: 0 });
  const [selection, setSelection] = useState(null);
  const [retry, setRetry] = useState(null);
  const [error, setError] = useState("");
  const path = serviceOptionsPath(schemeId, filters);
  const resource = useQuery({
    queryKey: schemeReadKey(path),
    queryFn: ({ signal }) => readSchemeManager(path, signal),
  });
  const reconcileAssignment = () => refreshAdminQueries(client, {
    predicate: ({ queryKey }) => affectsServiceAssignment(schemeId, queryKey),
  });
  const mutation = useMutation({
    mutationFn: ({ id }) => assignSchemeService(schemeId, id),
    networkMode: "always",
    retry: false,
    onSuccess() {
      void reconcileAssignment();
    },
  });
  const busy = mutation.isPending;
  const blocker = useBlocker(() => pending.current);
  const searchPending = search.trim() !== filters.search;
  const items = resource.data?.items ?? [];
  const page = resource.data?.pagination;
  const chosen = items.find(item => item.id === selection && item.canAssign && !item.assignedUuid);
  const canSubmit = Boolean(retry || (!resource.isError && !searchPending && chosen));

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

  function submit(event) {
    event.preventDefault();
    if (pending.current || !canSubmit) return;
    const option = retry ?? chosen;
    pending.current = true;
    setError("");
    mutation.mutate(option, {
      onSuccess: onAdded,
      onError(failure) {
        const unknown = assignmentOutcomeUnknown(failure);
        setRetry(unknown ? option : null);
        setError(unknown ? "Assignment could not be confirmed. Retry to check the same service." : schemeManagerError(failure));
        if ([404, 409].includes(failure.response?.status)) void resource.refetch({ cancelRefetch: false });
      },
      onSettled() { pending.current = false; },
    });
  }

  return <FormDialog title="Add Service" returnFocusRef={returnFocusRef} close={dismiss}>
    <form className="scheme-manager__surface scheme-service-modal" onSubmit={submit}>
      <h2 className="text-lg font-semibold">Add Service</h2>
      <p className="scheme-manager__muted text-sm">Adding a service links it to the draft as inactive.</p>
      <label className="scheme-field">Search services
        <input type="search" autoFocus maxLength={80} placeholder="Service name or code" value={search}
          readOnly={busy || Boolean(retry)}
          onKeyDown={event => {
            if (event.key === "Enter" || event.key === "Escape") event.preventDefault();
            if (event.key === "Escape") dismiss();
          }}
          onChange={event => { setSearch(event.target.value); setSelection(null); setError(""); }} />
      </label>
      {resource.isError ? <div className="scheme-feedback scheme-feedback--error" role="alert">
        <p>{schemeManagerError(resource.error)}</p>
        <button type="button" className="mt-1 underline" disabled={busy}
          onClick={() => resource.refetch({ cancelRefetch: false })}>Retry catalogue</button>
      </div> : searchPending || resource.isPending ? <p role="status">Loading services…</p>
        : items.length === 0 ? <p className="scheme-manager__muted text-sm" role="status">No matching services.</p>
          : <fieldset className="scheme-service-options" disabled={busy || Boolean(retry)}>
            <legend className="sr-only">Select a catalogue service</legend>
            {items.map(item => <label key={item.id} className="scheme-service-option">
              <input type="radio" name="service" value={item.id} checked={selection === item.id}
                disabled={!item.canAssign || Boolean(item.assignedUuid)}
                onChange={() => { setSelection(item.id); setError(""); }} />
              <span>
                <strong>{item.name}</strong>
                <small className="scheme-manager__muted">
                  {item.integration?.gatewayCode ? `${item.integration.gatewayCode} · ` : ""}{integrationLabel(item.integration)}
                </small>
                {item.canPrepareCatalogue ? <small className="scheme-manager__muted">Catalogue prepared automatically when added</small> :
                  item.catalogueStatus !== 1 && <small className="scheme-manager__muted">Catalogue inactive</small>}
              </span>
              {item.assignedUuid && <span className="scheme-state scheme-state--configured">Assigned</span>}
            </label>)}
          </fieldset>}
      {!searchPending && !resource.isError && page && (page.offset > 0 || page.total > page.limit) &&
        <div className="scheme-form__actions">
          <button type="button" className="scheme-button scheme-button--secondary" disabled={busy || Boolean(retry) || page.offset === 0}
            onClick={() => changePage(Math.max(0, page.offset - page.limit))}>Previous</button>
          <button type="button" className="scheme-button scheme-button--secondary" disabled={busy || Boolean(retry) || page.offset + page.limit >= page.total}
            onClick={() => changePage(page.offset + page.limit)}>Next</button>
        </div>}
      {error && <p tabIndex={-1} ref={alert} className="scheme-feedback scheme-feedback--error" role="alert">{error}</p>}
      {busy && <p className="scheme-manager__muted text-sm" role="status">Adding service…</p>}
      <div className="scheme-form__actions">
        <button type="button" className="scheme-button scheme-button--secondary" disabled={busy} onClick={dismiss}>Cancel</button>
        <button type="submit" className="scheme-button scheme-button--primary" disabled={busy || !canSubmit}>
          {retry ? "Retry assignment" : "Add Service"}
        </button>
      </div>
    </form>
  </FormDialog>;
}
