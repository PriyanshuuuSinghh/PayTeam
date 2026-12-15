import { useState } from "react";
import { Link } from "react-router-dom";
import SchemeAssignmentModal from "../modals/SchemeAssignmentModal";
import { useCustomerSchemeLookup } from "../hooks/useSchemeAssignments.js";
import { schemeManagerError } from "../utils/schemeErrors.js";

export default function SchemeCustomerPanel({ scheme, versionId }) {
  const [assigning, setAssigning] = useState(false);
  const {
    customerId,
    validation,
    error,
    resolution,
    member,
    lookUpCustomer,
    loading,
  } = useCustomerSchemeLookup();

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
        onSubmit={lookUpCustomer}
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
      {customerId && !error && loading && (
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
            <button
              className="gw-chip"
              type="button"
              onClick={() => setAssigning(true)}
            >
              Assign to this scheme
            </button>
          )}
          {!active && (
            <p className="text-sm">
              Activate this scheme to assign customers to it.
            </p>
          )}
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
