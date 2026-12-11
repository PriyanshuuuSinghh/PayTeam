import { useRef, useState } from "react";
import { useReadApi, refreshAdminData } from "../../../hooks/useReadApi.js";
import { toast } from "sonner";
import FormDialog from "../../../components/workspace/FormDialog";
import {
  assignCustomerSchemes,
  fetchCustomerSchemeResolution,
  fetchSchemeAssignmentOptions,
} from "../services/adminApi";
import { readSchemeManager } from "../services/schemeManagerApi";

const activeSchemePage = (scheme) => ({ items: scheme.status === 1 ? [scheme] : [] });

export default function SchemeAssignmentModal({
  customers,
  onClose,
  onAssigned,
  preferredSchemeId,
}) {
  const customerId = customers.length === 1 ? String(customers[0].id) : null;
  const [offset, setOffset] = useState(0);
  const [schemeId, setSchemeId] = useState(preferredSchemeId ?? "");
  const [savingError, setSavingError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const options = useReadApi({
    key: ["assignment-options", preferredSchemeId, offset],
    load: async ({ signal }) =>
      preferredSchemeId
        ? activeSchemePage(await readSchemeManager(`/${preferredSchemeId}`, signal))
        : fetchSchemeAssignmentOptions(offset, signal),
    group: "scheme-assignments",
  });
  const current = useReadApi({
    key: ["assignment-resolution", customerId],
    load: ({ signal }) => fetchCustomerSchemeResolution(customerId, signal),
    enabled: Boolean(customerId),
    group: "scheme-assignments",
  });
  const page = options.failed ? null : options.data;
  const resolution = current.failed ? null : current.data;
  const loadingError =
    options.failed &&
    (options.error.response?.status === 404
      ? "Scheme assignments are unavailable."
      : "Unable to load active schemes.");

  function changePage(nextOffset) {
    setSchemeId("");
    setOffset(nextOffset);
  }

  async function submit(event) {
    event.preventDefault();
    if (
      options.fetching ||
      !page?.items.some((scheme) => scheme.id === schemeId) ||
      savingRef.current
    )
      return;
    savingRef.current = true;
    setSaving(true);
    setSavingError("");
    try {
      const ids = new Set(customers.map(({ id }) => String(id)));
      const changed = await assignCustomerSchemes([...ids], schemeId);
      if (changed) void refreshAdminData("schemes", "scheme-assignments", "customers");
      toast.success(
        changed
          ? `Scheme assigned to ${changed} ${changed === 1 ? "customer" : "customers"}.`
          : "The selected scheme was already assigned.",
      );
      onAssigned();
    } catch (error) {
      setSavingError(
        error.response?.data?.message ||
          "Unable to save the assignment. Verify the current assignment before retrying.",
      );
      savingRef.current = false;
      setSaving(false);
    }
  }

  const pagination = page?.pagination;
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
          <h2 className="text-base font-semibold text-slate-900">Assign scheme</h2>
          <p className="text-slate-600">
            {customerId ? customers[0].name : `${customers.length} selected customers`}
          </p>
        </div>
        {resolution && (
          <div className="space-y-1 text-xs text-slate-600">
            <p>Assigned scheme: {resolution.assignedScheme?.name || "Unassigned"}</p>
            <p>
              Effective scheme: {resolution.effectiveScheme.name}
              {resolution.source === "default" ? " (default fallback)" : ""}
            </p>
          </div>
        )}
        {current.failed && !loadingError && (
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
            Assign to <strong>{page.items[0].name}</strong> ({page.items[0].code})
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
                  {scheme.name} ({scheme.code}){scheme.isDefault === 1 ? " · Default" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {pagination && (offset > 0 || offset + pagination.limit < pagination.total) && (
          <div className="flex gap-2">
            <button
              type="button"
              className="gw-chip"
              disabled={saving || offset === 0}
              onClick={() => changePage(Math.max(0, offset - pagination.limit))}
            >
              Previous schemes
            </button>
            <button
              type="button"
              className="gw-chip"
              disabled={saving || offset + pagination.limit >= pagination.total}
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
          <button type="button" className="gw-chip" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="admin-glass-selected rounded-xl px-3 py-2 disabled:opacity-50"
            disabled={!page?.items.some((scheme) => scheme.id === schemeId) || saving}
          >
            {saving ? "Assigning…" : "Assign scheme"}
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
