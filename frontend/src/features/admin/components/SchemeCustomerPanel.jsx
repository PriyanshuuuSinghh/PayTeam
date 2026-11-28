import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import SchemeAssignmentModal from "../modals/SchemeAssignmentModal";
import { fetchBackendUserById, fetchCustomerSchemeResolution } from "../services/adminApi";
import { schemeManagerError, schemeQueryId } from "../services/schemeManagerApi";

export default function SchemeCustomerPanel({ scheme, versionId, revision }) {
  const [lookup, setLookup] = useState(null);
  const [result, setResult] = useState(null);
  const [validation, setValidation] = useState("");
  const [assigning, setAssigning] = useState(false);
  const customer = result?.lookup === lookup && result?.revision === revision ? result : null;

  useEffect(() => {
    if (!lookup) return;
    const controller = new AbortController();
    Promise.all([
      fetchCustomerSchemeResolution(lookup.id, controller.signal),
      fetchBackendUserById(lookup.id, { signal: controller.signal }),
    ]).then(([resolution, profile]) => {
      if (!controller.signal.aborted) setResult({ lookup, revision, resolution, member: profile.data });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ lookup, revision, error: schemeManagerError(error) });
    });
    return () => controller.abort();
  }, [lookup, revision]);

  if (!scheme) return null;
  const active = scheme.status === 1;
  const directory = new URLSearchParams({ assignScheme: scheme.id });
  if (versionId) directory.set("fromVersion", versionId);

  return <section className="gw-panel min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Customer assignments</h3>
      {active && <Link className="gw-chip" to={`/admin/users?${directory}`}>Select customers in Users</Link>}
    </div>
    <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      const id = schemeQueryId(new FormData(event.currentTarget).get("customerId").trim());
      setValidation(id ? "" : "Enter a valid customer ID.");
      setLookup(id ? { id } : null);
    }}>
      <label className="grid min-w-0 gap-1">Customer ID
        <input name="customerId" inputMode="numeric" required maxLength={20}
          className="admin-glass-control max-w-full rounded-xl border px-3 py-2" />
      </label>
      <button className="gw-chip" type="submit">Look up customer</button>
    </form>
    {validation && <p role="alert">{validation}</p>}
    {lookup && !customer && <p role="status">Loading customer assignment…</p>}
    {customer?.error && <p role="alert">{customer.error}</p>}
    {customer?.resolution && <div className="space-y-2">
      <p className="font-semibold">{customer.member.name} (#{lookup.id})</p>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div><dt>Assigned scheme</dt><dd>{customer.resolution.assignedScheme?.name ?? "Unassigned"}</dd></div>
        <div><dt>Effective scheme</dt><dd>{customer.resolution.effectiveScheme.name}
          {customer.resolution.source === "default" && " (default fallback)"}</dd></div>
      </dl>
      {active && customer.member.status === "active" && <button className="gw-chip" type="button"
        onClick={() => setAssigning(true)}>Assign to this scheme</button>}
      {!active && <p className="text-sm">Activate this scheme to assign customers to it.</p>}
    </div>}
    {assigning && customer?.member && <SchemeAssignmentModal customers={[{ ...customer.member, id: lookup.id }]}
      preferredSchemeId={scheme.id} onClose={() => setAssigning(false)} onAssigned={() => {
        setAssigning(false);
        setLookup({ id: lookup.id });
      }} />}
  </section>;
}
