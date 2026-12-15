import FormDialog from "../../../components/workspace/FormDialog";
import { useSchemeServiceOptions } from "../hooks/useSchemeServiceOptions.js";
import { integrationLabel } from "../utils/serviceCatalogueOptions.js";
import { schemeManagerError } from "../utils/schemeErrors.js";

export default function AddSchemeServiceModal({
  schemeId,
  onClose,
  onAdded,
  returnFocusRef,
}) {
  const {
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
  } = useSchemeServiceOptions({ schemeId, onClose, onAdded });
  return (
    <FormDialog
      title="Add Service"
      returnFocusRef={returnFocusRef}
      close={dismiss}
    >
      <form
        className="scheme-manager__surface scheme-service-modal"
        onSubmit={submit}
      >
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
              if (event.key === "Enter" || event.key === "Escape")
                event.preventDefault();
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
          <fieldset
            className="scheme-service-options"
            disabled={busy || Boolean(retry)}
          >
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
                    {item.integration?.gatewayCode
                      ? `${item.integration.gatewayCode} · `
                      : ""}
                    {integrationLabel(item.integration)}
                  </small>
                  {item.canPrepareCatalogue ? (
                    <small className="scheme-manager__muted">
                      Catalogue prepared automatically when added
                    </small>
                  ) : (
                    item.catalogueStatus !== 1 && (
                      <small className="scheme-manager__muted">
                        Catalogue inactive
                      </small>
                    )
                  )}
                </span>
                {item.assignedUuid && (
                  <span className="scheme-state scheme-state--configured">
                    Assigned
                  </span>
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
                onClick={() =>
                  changePage(Math.max(0, page.offset - page.limit))
                }
              >
                Previous
              </button>
              <button
                type="button"
                className="scheme-button scheme-button--secondary"
                disabled={
                  busy ||
                  Boolean(retry) ||
                  page.offset + page.limit >= page.total
                }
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
