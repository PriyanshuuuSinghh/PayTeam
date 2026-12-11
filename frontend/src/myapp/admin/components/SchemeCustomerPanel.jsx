import { useState } from "react";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { Link } from "react-router-dom";
import SchemeAssignmentModal from "../modals/SchemeAssignmentModal";
import { fetchBackendUserById, fetchCustomerSchemeResolution } from "../services/adminApi";
import { schemeManagerError, schemeQueryId } from "../services/schemeManagerApi";

export default function SchemeCustomerPanel({ scheme, versionId }) {
  const [customerId, setCustomerId] = useState(null);
  const [validation, setValidation] = useState("");
  const [assigning, setAssigning] = useState(false);
  const assignment = useReadApi({
    key: ["scheme-assignment-resolution", customerId],
    load: ({ signal }) => fetchCustomerSchemeResolution(customerId, signal),
    enabled: Boolean(customerId),
    group: "scheme-assignments",
  });
  const profile = useReadApi({
    key: ["admin-directory", "profile", customerId],
    load: async ({ signal }) => (await fetchBackendUserById(customerId, { signal })).data,
    enabled: Boolean(customerId),
    group: "scheme-assignments",
  });
  const error = assignment.error ?? profile.error;
  const resolution = error ? null : assignment.data;
  const member = error ? null : profile.data;

  if (!scheme) return null;
  const active = scheme.status === 1;
  const directory = new URLSearchParams({ assignScheme: scheme.id });
  if (versionId) directory.set("fromVersion", versionId);

  return (
    <section className="gw-panel min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Customer assignments</h3>
        {active && (
          <Link className="gw-chip" to={`/admin/users?${directory}`}>
            Select customers in Users
          </Link>
        )}
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const id = schemeQueryId(new FormData(event.currentTarget).get("customerId").trim());
          setValidation(id ? "" : "Enter a valid customer ID.");
          if (id && customerId === id) {
            void assignment.refresh();
            void profile.refresh();
          } else setCustomerId(id);
        }}
      >
        <label className="grid min-w-0 gap-1">
          Customer ID
          <input
            name="customerId"
            inputMode="numeric"
            required
            maxLength={20}
            className="admin-glass-control max-w-full rounded-xl border px-3 py-2"
          />
        </label>
        <button className="gw-chip" type="submit">
          Look up customer
        </button>
      </form>
      {validation && <p role="alert">{validation}</p>}
      {customerId && !error && (assignment.loading || profile.loading) && (
        <p role="status">Loading customer assignment…</p>
      )}
      {error && <p role="alert">{schemeManagerError(error)}</p>}
      {resolution && member && (
        <div className="space-y-2">
          <p className="font-semibold">
            {member.name} (#{customerId})
          </p>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt>Assigned scheme</dt>
              <dd>{resolution.assignedScheme?.name ?? "Unassigned"}</dd>
            </div>
            <div>
              <dt>Effective scheme</dt>
              <dd>
                {resolution.effectiveScheme.name}
                {resolution.source === "default" && " (default fallback)"}
              </dd>
            </div>
          </dl>
          {active && member.status === "active" && (
            <button className="gw-chip" type="button" onClick={() => setAssigning(true)}>
              Assign to this scheme
            </button>
          )}
          {!active && <p className="text-sm">Activate this scheme to assign customers to it.</p>}
        </div>
      )}
      {assigning && member && (
        <SchemeAssignmentModal
          customers={[{ ...member, id: customerId }]}
          preferredSchemeId={scheme.id}
          onClose={() => setAssigning(false)}
          onAssigned={() => setAssigning(false)}
        />
      )}
    </section>
  );
}
