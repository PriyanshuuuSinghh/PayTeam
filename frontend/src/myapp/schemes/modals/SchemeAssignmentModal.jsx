import FormDialog from "../../../components/workspace/FormDialog";
import { useSchemeAssignments } from "../hooks/useSchemeAssignments.js";

export default function SchemeAssignmentModal({
  customers,
  onClose,
  onAssigned,
  preferredSchemeId,
}) {
  const {
    customerId,
    offset,
    schemeId,
    setSchemeId,
    savingError,
    saving,
    page,
    resolution,
    resolutionFailed,
    loadingError,
    pagination,
    changePage,
    submit,
  } = useSchemeAssignments({ customers, preferredSchemeId, onAssigned });

  return (
    <FormDialog
      title="Assign scheme"
      close={() => {
        if (!saving) onClose();
      }}
    >
      <form
        onSubmit={submit}
        className="admin-glass-menu admin-glass-modal space-y-4 rounded-2xl border border-white p-6 text-sm"
      >
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Assign scheme
          </h2>
          <p className="text-slate-600">
            {customerId
              ? customers[0].name
              : `${customers.length} selected customers`}
          </p>
        </div>
        {resolution && (
          <div className="space-y-1 text-xs text-slate-600">
            <p>
              Assigned scheme: {resolution.assignedScheme?.name || "Unassigned"}
            </p>
            <p>
              Effective scheme: {resolution.effectiveScheme.name}
              {resolution.source === "default" ? " (default fallback)" : ""}
            </p>
          </div>
        )}
        {resolutionFailed && !loadingError && (
          <p role="status" className="text-xs text-slate-600">
            Current assignment could not be loaded.
          </p>
        )}
        {loadingError ? (
          <p role="alert">{loadingError}</p>
        ) : !page ? (
          <p role="status">Loading active schemes…</p>
        ) : page.items.length === 0 ? (
          <p role="status">
            {preferredSchemeId
              ? "The selected scheme is inactive."
              : "No active schemes on this page."}
          </p>
        ) : preferredSchemeId ? (
          <p>
            Assign to <strong>{page.items[0].name}</strong> (
            {page.items[0].code})
          </p>
        ) : (
          <label className="block font-semibold text-slate-700">
            Active scheme
            <select
              required
              value={schemeId}
              onChange={(event) => setSchemeId(event.target.value)}
              disabled={saving}
              className="admin-glass-control mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2"
            >
              <option value="">Select a scheme</option>
              {page.items.map((scheme) => (
                <option key={scheme.id} value={scheme.id}>
                  {scheme.name} ({scheme.code})
                  {scheme.isDefault === 1 ? " · Default" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {pagination &&
          (offset > 0 || offset + pagination.limit < pagination.total) && (
            <div className="flex gap-2">
              <button
                type="button"
                className="gw-chip"
                disabled={saving || offset === 0}
                onClick={() =>
                  changePage(Math.max(0, offset - pagination.limit))
                }
              >
                Previous schemes
              </button>
              <button
                type="button"
                className="gw-chip"
                disabled={
                  saving || offset + pagination.limit >= pagination.total
                }
                onClick={() => changePage(offset + pagination.limit)}
              >
                Next schemes
              </button>
            </div>
          )}
        {savingError && (
          <p role="alert" className="text-rose-700">
            {savingError}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="gw-chip"
            disabled={saving}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="admin-glass-selected rounded-xl px-3 py-2 disabled:opacity-50"
            disabled={
              !page?.items.some((scheme) => scheme.id === schemeId) || saving
            }
          >
            {saving ? "Assigning…" : "Assign scheme"}
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
