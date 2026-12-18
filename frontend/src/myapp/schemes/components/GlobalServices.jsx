import { useState } from "react";
import { toast } from "sonner";
import ConfirmModal from "../../../components/feedback/ConfirmModal";
import { refreshAdminData } from "../../../hooks/useReadApi.js";
import { getGlobalServices, changeGlobalService } from "../schemeApi.js";
import { useSchemeRead } from "../hooks/useSchemeRead.js";
import { PageState } from "./SchemePageLayout";

export default function GlobalServices() {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const resource = useSchemeRead(["global-services"], getGlobalServices, open);
  const action = selected?.status === 1 ? "Deactivate" : "Activate";

  async function confirm() {
    if (busy || !selected) return;
    setBusy(true);
    try {
      await changeGlobalService(selected);
      toast.success(
        `${selected.name} ${selected.status === 1 ? "deactivated" : "activated"} globally.`,
      );
    } catch (error) {
      toast.error(
        error.response?.status === 409
          ? "Another admin changed this service. Review the latest status."
          : "Could not confirm the change. Check the latest status before retrying.",
      );
    } finally {
      setSelected(null);
      try {
        await refreshAdminData("schemes", "scheme-assignments");
      } catch {
        toast.error("Refresh the page to see the latest status.");
      } finally {
        setBusy(false);
      }
    }
  }

  return (
    <details
      className="scheme-manager__surface p-4"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        Global service availability
      </summary>
      <p className="my-3 text-sm">
        Applies across all schemes. Each scheme keeps its own permissions and
        pricing.
      </p>
      {open && (
        <PageState resource={resource} empty="No integrated services found.">
          {(rows) => (
            <div className="scheme-table-wrap">
              <table className="scheme-table">
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Global status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td>{row.name}</td>
                      <td>{row.status === 1 ? "Active" : "Inactive"}</td>
                      <td>
                        <button
                          type="button"
                          className="scheme-button scheme-button--secondary"
                          disabled={busy}
                          onClick={() => setSelected(row)}
                        >
                          {row.status === 1 ? "Deactivate" : "Activate"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PageState>
      )}
      {selected && (
        <ConfirmModal
          busy={busy}
          title={`${action} ${selected.name} across all schemes?`}
          tone={selected.status === 1 ? "danger" : "primary"}
          description={
            selected.status === 1
              ? "This blocks new use across all schemes. Pending transactions continue to reconcile."
              : "Eligible customers can use this service where pricing, scheme permissions and provider settings allow it."
          }
          confirmLabel={action}
          onCancel={() => setSelected(null)}
          onConfirm={confirm}
        />
      )}
    </details>
  );
}
