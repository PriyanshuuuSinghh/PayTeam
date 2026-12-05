import { lazy, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, Plus } from "lucide-react";
import { Link, useBlocker, useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import FormDialog from "../../../components/workspace/FormDialog";
import ConfirmModal from "../../../components/feedback/ConfirmModal";
import AdminPageBoundary from "../AdminPageBoundary";
import { refreshAdminQueries } from "../adminQueryClient";
import { readSchemeManager, schemeManagerError, writeSchemeManager } from "../services/schemeManagerApi";
import { affectsSchemeRead, schemeReadKey } from "../services/schemeQueryKeys";
import { describePricing, newOperatorPricing, newRule, operatorPricingPayload, validCoinsMultiplier } from "../services/pricingWorkspace";

const AdvancedPricing = lazy(() => import("./SchemePricingEditor"));
const AddOperator = lazy(() => import("../modals/AddSchemeOperatorModal"));
const hasLegacyCashback = ({ pricing }) => Boolean(pricing?.cashback && pricing.cashback.type !== "disabled");
const STANDARD_PAYIN_GATEWAYS = new Set(["SILVER_PG_2", "SILVER_PG_3", "SILVER_PG_5", "PREMIUM_PG_3"]);
const STANDARD_PAYIN_OPERATORS = ["UPI", "VISA", "RUPAY", "MASTERCARD", "CORPORATE"];

function PricingFields({ operator, rule, setRule, disabled, advanced }) {
  // Previously saved caps still affect the server calculation. Show them only
  // when present; this UI cleanup must not silently change existing rates.
  const savedCaps = rule.type && rule.type !== "disabled" ? [
    rule.minimum != null && rule.minimum !== "" ? `Min ₹${rule.minimum}` : null,
    rule.maximum != null && rule.maximum !== "" ? `Max ₹${rule.maximum}` : null,
  ].filter(Boolean).join(" · ") : "";
  return <>
    <td><select aria-label={`${operator} Service Charge Type`} value={rule.type} disabled={disabled} onChange={event => setRule(newRule(event.target.value))}>
      <option value="" disabled>Not set</option>
      <option value="disabled">No charge</option>
      <option value="flat">Flat</option><option value="percentage">Percentage</option><option value="slab">Slab</option>
    </select></td>
    <td><div className="scheme-charge-cell">{rule.type === "slab" ?
      <button type="button" className="scheme-button scheme-button--secondary scheme-range-button"
        aria-label={`Edit service charge ranges for ${operator}`} disabled={disabled} onClick={advanced}>
        Edit ranges ({rule.slabs.length})
      </button> : ["flat", "percentage"].includes(rule.type) ?
      <input aria-label={`${operator} Service Charge (${rule.type === "flat" ? "INR" : "%"})`} inputMode="decimal"
        value={rule.value} disabled={disabled} onChange={event => setRule({ ...rule, value: event.target.value })} /> :
      <input aria-label={`${operator} Service Charge`} disabled value={rule.type === "disabled" ? "0" : ""} placeholder="Not set" />}
      {savedCaps && <small className="scheme-manager__muted scheme-saved-caps">{savedCaps}</small>}
    </div></td>
  </>;
}

function InstantChargeFields({ operator, rule, setRule, disabled }) {
  const valueDisabled = disabled || rule.type === "disabled";
  return <>
    <td><select aria-label={`${operator} Instant Charge Type`} value={rule.type} disabled={disabled}
      onChange={event => setRule(newRule(event.target.value))}>
      <option value="disabled">No Charge</option><option value="flat">Flat</option><option value="percentage">Percentage</option>
    </select></td>
    <td><input aria-label={`${operator} Instant Charge`} inputMode="decimal"
      value={rule.type === "disabled" ? "0" : rule.value} disabled={valueDisabled}
      placeholder={rule.type === "percentage" ? "%" : "INR"}
      onChange={event => setRule({ ...rule, value: event.target.value })} /></td>
  </>;
}

function CoinsField({ operator, value, onChange, disabled }) {
  return <td><input aria-label={`${operator} Coins value`} inputMode="decimal" value={value} disabled={disabled}
    aria-describedby="scheme-coins-help" onChange={event => onChange(event.target.value)} /></td>;
}

const COINS_HELP = "Coins are calculated by multiplying the payment amount by the Coins value configured for the user's scheme. For example, a Coins value of 0.5 awards 500 coins on a ₹1,000 payment.";

function VersionChanges({ review }) {
  const value = status => status === null ? "Not linked" : status === 1 ? "Active" : "Inactive";
  return <>
    <p className="text-sm">Publishing records the changes below for the entire scheme. Only approved operators can be used by customers.</p>
    {review.changes.length ? <ul className="space-y-3">{review.changes.map(service => <li key={service.serviceId} className="scheme-rule text-sm">
      <strong>{service.serviceName}</strong>
      <ul className="mt-2 space-y-2">{service.changes.map(change => <li key={change.operatorId ?? "status"}>
        {change.operatorId ? <><strong>{change.operatorName}</strong>
          <div>Service charge: {describePricing(change.from?.charge)} → {describePricing(change.to?.charge)}</div>
          <div>Instant charge: {describePricing(change.from?.instantCharge ?? newRule("disabled"))} → {describePricing(change.to?.instantCharge ?? newRule("disabled"))}</div>
          <div>Coins value: {change.from?.coinsMultiplier ?? "0.0000"} → {change.to?.coinsMultiplier ?? "0.0000"}</div>
          </> :
          <>Availability: {value(change.from)} → {value(change.to)}</>}
      </li>)}</ul>
    </li>)}</ul> : !review.blocker && <p className="scheme-manager__muted text-sm">No differences in service availability or operator pricing.</p>}
  </>;
}

export default function ServicePricingWorkspace({ service, path, historical }) {
  const client = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const schemeId = service.scheme.id;
  const [editing, setEditing] = useState(null);
  const [dialog, setDialog] = useState(() => location.state?.openAvailability && !historical ? { type: "status" } : null);
  const [advancedDirty, setAdvancedDirty] = useState(false);
  const [error, setError] = useState(null);
  const [retry, setRetry] = useState(null);
  const [busy, setBusy] = useState(false);
  const [credential] = useState(() => localStorage.getItem("accessToken"));
  const pending = useRef(false);
  const operatorPending = useRef(false);
  const focusOperator = useRef(null);
  const addButton = useRef(null);
  const approved = service.operators.filter(operator => operator.approved);
  const standardPayin = !historical && STANDARD_PAYIN_GATEWAYS.has(service.integration?.gatewayCode);
  const legacyActive = standardPayin ? service.operators.filter(operator => operator.approved && !STANDARD_PAYIN_OPERATORS.includes(operator.code)) : [];
  const operators = historical ? service.operators.filter(operator => operator.approved || operator.pricing) :
    standardPayin ? STANDARD_PAYIN_OPERATORS.flatMap(code => service.operators.filter(operator => operator.code === code)) :
    service.operators.filter(operator => operator.code !== "PG5_CHECKOUT");
  const dirty = Boolean(editing) || advancedDirty;
  const separate = service.integration?.status === "managed_separately";
  const editable = !historical && !separate;
  const versionPath = service.version && `/${schemeId}/versions/${service.version.id}`;
  const queryPath = versionPath && `${versionPath}/publication-review`;
  const review = useQuery({
    queryKey: schemeReadKey(queryPath),
    queryFn: ({ signal }) => readSchemeManager(queryPath, signal),
    enabled: dialog?.type === "publish" && Boolean(versionPath) && !retry,
    staleTime: 0, refetchOnWindowFocus: false,
  });
  const write = useMutation({ mutationFn: ({ method, url, body }) => writeSchemeManager(method, url, body), networkMode: "always" });
  const blocker = useBlocker(() => localStorage.getItem("accessToken") === credential && (dirty || pending.current || operatorPending.current));
  useEffect(() => {
    if (!location.state?.openAvailability || historical) return;
    const { pathname, search, hash, state } = location;
    void navigate(pathname + search + hash, { replace: true, preventScrollReset: true, state: { ...state, openAvailability: false } });
  }, [historical, location, navigate]);
  useEffect(() => {
    if (dialog || !focusOperator.current) return;
    const row = document.getElementById(`operator-${focusOperator.current}`);
    if (!row) return;
    focusOperator.current = null;
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
    row.querySelector("select:enabled")?.focus();
  }, [dialog, service.operators]);
  useEffect(() => {
    if (blocker.state === "blocked" && (pending.current || operatorPending.current)) blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!dirty && !busy) return;
    const unload = event => {
      if (localStorage.getItem("accessToken") !== credential) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [dirty, busy, credential]);

  function change(operator, field, rule) {
    setError(null);
    setEditing(previous => {
      const next = previous ?? { revision: service.revision, rows: {}, baselines: {} };
      const baselines = Object.hasOwn(next.baselines, operator.id) ? next.baselines :
        { ...next.baselines, [operator.id]: JSON.stringify(operator.pricing) };
      const current = next.rows[operator.id] ?? newOperatorPricing(operator.pricing);
      return { ...next, baselines, rows: { ...next.rows, [operator.id]: { ...current, [field]: rule } } };
    });
  }
  function reloadConfiguration() {
    setEditing(null);
    setError(null);
    setRetry(null);
    setDialog(null);
    void client.invalidateQueries({ queryKey: schemeReadKey(path), exact: true });
  }
  const configurationFor = operator => editing?.rows[operator.id] ?? newOperatorPricing(operator.pricing);
  const chargeFor = operator => configurationFor(operator).charge;
  const instantChargeFor = operator => configurationFor(operator).instantCharge;
  const coinsMultiplierFor = operator => configurationFor(operator).coinsMultiplier;

  async function submit(request) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await write.mutateAsync(request);
      const workspace = request.method === "PUT";
      if (workspace ? typeof result?.revision !== "string" || result.uuid !== service.uuid :
        !["published", "retired"].includes(result?.status)) throw new Error("The write could not be confirmed.");
      if (localStorage.getItem("accessToken") !== credential) return;
      if (workspace) {
        await client.cancelQueries({ queryKey: schemeReadKey(path), exact: true });
        if (localStorage.getItem("accessToken") !== credential) return;
        client.setQueryData(schemeReadKey(path), result);
      }
      setRetry(null);
      const savedIds = new Set(request.body.rows?.map(row => row.operatorId));
      setEditing(previous => {
        if (!previous || !workspace) return null;
        const remaining = Object.entries(previous.rows).filter(([id]) => !savedIds.has(id));
        if (!remaining.length) return null;
        const unchanged = remaining.every(([id]) => {
          const operator = result.operators.find(item => item.id === id);
          return operator?.configurable && JSON.stringify(operator.pricing) === previous.baselines[id];
        });
        return { revision: unchanged ? result.revision : previous.revision, rows: Object.fromEntries(remaining),
          baselines: Object.fromEntries(remaining.map(([id]) => [id, previous.baselines[id]])) };
      });
      setDialog(null);
      await refreshAdminQueries(client, { predicate: ({ queryKey }) => {
        if (!affectsSchemeRead(request.url, queryKey)) return false;
        if (!workspace) return true;
        const [route, query] = queryKey[2].split("?");
        if (route === path) return Boolean(query) && new URLSearchParams(query).get("version") === result.version?.id;
        if (route.startsWith(`/${schemeId}/services/`)) return !query && result.version?.id !== service.version?.id;
        return !route.endsWith("/service-options");
      } });
      if (localStorage.getItem("accessToken") === credential) toast.success(workspace ? "Changes saved." : "Publication confirmed.");
    } catch (failure) {
      const status = failure.response?.status;
      const uncertain = !status || status === 408 || status >= 500;
      const operatorId = failure.response?.data?.errors?.[0]?.operatorId;
      const operator = operators.find(item => item.id === operatorId);
      if (uncertain) void client.invalidateQueries({
        predicate: ({ queryKey }) => affectsSchemeRead(request.url, queryKey), refetchType: "none",
      });
      setRetry(uncertain ? request : null);
      setError({
        message: uncertain ? "The result could not be confirmed. Retry the same request or reload the saved configuration." :
          [operator?.name, schemeManagerError(failure)].filter(Boolean).join(": "),
        stale: ["SCHEME_WORKSPACE_STALE", "SCHEME_REVIEW_STALE"].includes(failure.response?.data?.code),
      });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function save({ status, operatorId } = {}) {
    const rows = Object.entries(editing?.rows ?? {}).filter(([id]) => !operatorId || id === operatorId);
    if (rows.some(([, config]) => !config.charge.type || !config.instantCharge.type)) {
      setError({ message: "Choose a service and instant charge type for each edited operator." });
      return;
    }
    if (rows.some(([, config]) => !validCoinsMultiplier(config.coinsMultiplier))) {
      setError({ message: "Enter a Coins value of zero or more with up to four decimal places for each edited operator." });
      return;
    }
    void submit({ method: "PUT", url: `${path}/pricing-draft`, body: {
      revision: editing?.revision ?? service.revision,
      rows: rows.map(([id, config]) => ({ operatorId: id, ...operatorPricingPayload(config) })),
      ...(status === undefined ? {} : { status }),
    } });
  }

  async function operatorAdded(result) {
    if (localStorage.getItem("accessToken") !== credential) return;
    await refreshAdminQueries(client, {
      predicate: ({ queryKey, state }) => queryKey[0] === "schemes" &&
        (state.data?.serviceId === result.serviceId || queryKey[2] === path ||
          (queryKey[1] === schemeId && /^\/\d+\/audit\?/.test(queryKey[2] ?? ""))),
    });
    focusOperator.current = result.operatorId;
    setDialog(null);
    if (localStorage.getItem("accessToken") === credential) toast.success(result.approved ?
      "Payment method approved. Save its pricing and publish the scheme." : result.added ?
      `Operator linked for configuration (${result.operatorCode ?? "unapproved"}). Customer availability requires gateway approval.` : "Operator is already linked to this service.");
  }

  async function activateStandardOperators() {
    if (pending.current || dirty || localStorage.getItem("accessToken") !== credential) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setDialog(null);
    try {
      const result = await write.mutateAsync({ method: "POST", url: `${path}/operators/activate-standard`, body: {} });
      if (result?.activated !== true || result.gatewayCode !== service.integration?.gatewayCode) throw new Error("Activation could not be confirmed.");
      if (localStorage.getItem("accessToken") !== credential) return;
      await refreshAdminQueries(client, { predicate: ({ queryKey }) => queryKey[0] === "schemes" });
      toast.success(result.preparationOnly ? "Operator mappings activated. Checkout remains disabled." : "Standard operators activated.");
    } catch (failure) {
      if (localStorage.getItem("accessToken") === credential) {
        setError({ message: failure.response ? schemeManagerError(failure) : "Activation could not be confirmed. Reload the configuration before retrying." });
        void client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === "schemes" });
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const enabled = service.status === 1;
  const preparing = service.integration?.pricingPreparationAllowed === true;
  const activationBlockers = !enabled ? [
    service.catalogueStatus !== 1 && "The master catalogue service is inactive.",
    service.integration?.status !== "configured" && !preparing && "The gateway configuration is unavailable.",
    (!approved.length || approved.some(operator => !operator.pricing)) && "Save pricing for every approved operator before enabling this service.",
  ].filter(Boolean) : [];
  if (separate) activationBlockers.push("Add Money availability is managed separately.");
  const disabled = busy || Boolean(retry);
  const advanced = dialog?.type === "advanced" ? operators.find(operator => operator.id === dialog.operatorId) : null;
  const errorNotice = error && <div className="scheme-feedback scheme-feedback--error" role="alert">
    <p>{error.message}</p>
    {retry && <button type="button" className="mt-2 underline" disabled={busy} onClick={() => submit(retry)}>Retry request</button>}
    {(retry || error.stale) && <button type="button" className="mt-2 ml-3 underline" disabled={busy}
      onClick={() => setDialog({ type: "reload" })}>Reload configuration</button>}
  </div>;

  return <section className="space-y-3">
    <header className="scheme-manager__header">
      <h1 className="text-2xl font-semibold">{service.scheme.name} ({schemeId}) / {service.name}</h1>
      {editable && standardPayin && (legacyActive.length > 0 || operators.some(operator => !operator.approved)) && <button type="button" className="scheme-button scheme-button--primary" disabled={dirty || disabled || operators.length !== 5 || operators.some(operator => !operator.pricing) || service.version?.status !== "published"} onClick={() => setDialog({ type: "activate-standard" })}>Activate standard operators</button>}
      {editable && !standardPayin && <button ref={addButton} type="button" className="scheme-button scheme-button--primary" aria-haspopup="dialog"
        disabled={dirty || disabled || service.catalogueStatus !== 1} onClick={() => setDialog({ type: "operator" })}>
        <Plus size={16} aria-hidden="true" /> Add Operator
      </button>}
    </header>
    {!dialog && errorNotice}
    {preparing && <p className="scheme-manager__muted text-sm" role="status">Pricing preparation only. This gateway is disabled for customer payments until provider verification is complete.</p>}
    {standardPayin && operators.some(operator => !operator.approved) && <p className="scheme-manager__muted text-sm" role="status">Save and publish all five operator prices. Staged operators require activation before they can be used for customer payments.</p>}
    {legacyActive.length > 0 && <details className="scheme-rule text-sm">
      <summary>Previous payment methods — still active until operator transition</summary>
      <p className="scheme-manager__muted">These mappings remain in use until the replacement pricing and gateway policy are ready. Their history is preserved.</p>
      <ul className="space-y-1">{legacyActive.map(operator => <li key={operator.id}>{operator.name}: Service {describePricing(operator.pricing?.charge)} · Instant {describePricing(operator.pricing?.instantCharge ?? newRule("disabled"))} · Coins {operator.pricing?.coinsMultiplier ?? "Not set"}</li>)}</ul>
    </details>}
    <div className="scheme-manager__surface scheme-table-wrap scheme-pricing-scroll" role="region" aria-label="Operator pricing" tabIndex={0}>
      <table className="scheme-table scheme-pricing-table">
      <thead><tr><th scope="col">Operator</th>
        <th scope="col">Service Charge Type</th><th scope="col">Service Charge</th><th scope="col">Instant Charge Type</th>
        <th scope="col">Instant Charge</th><th scope="col">Coins <details className="scheme-coins-help">
          <summary aria-label="Coins information" title={COINS_HELP}><Info size={14} aria-hidden="true" /></summary>
          <span id="scheme-coins-help" role="tooltip">{COINS_HELP}</span>
        </details></th><th scope="col">Action</th></tr></thead>
      <tbody>{operators.map(operator => {
        const charge = chargeFor(operator);
        const instantCharge = instantChargeFor(operator);
        const canEdit = editable && operator.configurable && !hasLegacyCashback(operator);
        return <tr key={operator.id} id={`operator-${operator.id}`}>
          <th scope="row">{operator.name}
            {!operator.approved && <small className="scheme-manager__muted block">{standardPayin ? "Pricing setup · activation pending" : "Unavailable to customers"}</small>}
          </th>
          <PricingFields operator={operator.name} rule={charge}
            setRule={rule => change(operator, "charge", rule)} disabled={!canEdit || disabled}
            advanced={() => setDialog({ type: "advanced", operatorId: operator.id })} />
          <InstantChargeFields operator={operator.name} rule={instantCharge}
            setRule={rule => change(operator, "instantCharge", rule)} disabled={!canEdit || disabled} />
          <CoinsField operator={operator.name} value={coinsMultiplierFor(operator)} disabled={!canEdit || disabled}
            onChange={value => change(operator, "coinsMultiplier", value)} />
          <td>{editable && <button type="button" className="scheme-button scheme-button--primary"
            aria-label={`Submit ${operator.name}`} disabled={!canEdit || disabled || !editing?.rows[operator.id]}
            onClick={() => save({ operatorId: operator.id })}>Submit</button>}</td>
        </tr>;
      })}</tbody>
    </table>
    {!operators.length && <p className="scheme-empty" role="status">This service has no linked operators.</p>}
    </div>
    <div className="scheme-workspace-toolbar">
      <div className="scheme-header-actions ml-auto">
        {dirty && <span className="scheme-manager__muted text-sm" role="status">Unsaved changes</span>}
        {historical && <Link className="scheme-button scheme-button--secondary" to={location.pathname}
          state={{ ...location.state, openAvailability: false }}>Current configuration</Link>}
        {editable && <button className="scheme-button scheme-button--secondary" type="button" disabled={!dirty || disabled}
          onClick={() => save()}>Save</button>}
        {editable && <button className="scheme-button scheme-button--primary" type="button" disabled={dirty || disabled || service.version?.status !== "draft"}
          onClick={() => { setError(null); setDialog({ type: "publish" }); }}>Publish</button>}
      </div>
    </div>
    {advanced && <AdminPageBoundary><AdvancedPricing operator={advanced} charge={chargeFor(advanced)}
      onDirty={() => setAdvancedDirty(true)} onClose={() => { setAdvancedDirty(false); setDialog(null); }}
      onApply={row => { change(advanced, "charge", row); setAdvancedDirty(false); setDialog(null); }} /></AdminPageBoundary>}
    {dialog?.type === "operator" && <AdminPageBoundary><AddOperator path={path} uuid={service.uuid}
      onPendingChange={value => { operatorPending.current = value; }}
      close={() => setDialog(null)} onAdded={operatorAdded} returnFocusRef={addButton} /></AdminPageBoundary>}
    {dialog?.type === "status" && <FormDialog title="Service availability" close={() => { if (!pending.current) setDialog(null); }}>
      <div className="scheme-manager__surface scheme-service-modal">
        <h2 className="text-lg font-semibold">{enabled ? "Disable service?" : "Enable service?"}</h2>
        <p className="text-sm">{preparing ? "Publishing saves the scheme configuration. Customer payments remain unavailable until the gateway is verified and enabled." : "Publishing applies this change to customers."}</p>
        {activationBlockers.length > 0 && <ul className="list-disc pl-5 text-sm">{activationBlockers.map(reason => <li key={reason}>{reason}</li>)}</ul>}
        {errorNotice}
        <div className="scheme-form__actions">
          <button className="scheme-button scheme-button--secondary" type="button" disabled={busy} onClick={() => setDialog(null)}>Close</button>
          <button className="scheme-button scheme-button--primary" type="button" disabled={disabled || activationBlockers.length > 0}
            onClick={() => save({ status: enabled ? 0 : 1 })}>{enabled ? "Disable" : "Enable"}</button>
        </div>
      </div>
    </FormDialog>}
    {dialog?.type === "publish" && <FormDialog title="Review scheme publication" wide close={() => { if (!pending.current) setDialog(null); }}>
      <div className="scheme-manager__surface scheme-service-modal">
        <h2 className="text-lg font-semibold">Review scheme publication</h2>
        {review.isFetching && !review.data && <p role="status">Loading publication review…</p>}
        {review.isError && <div role="alert">{schemeManagerError(review.error)}{" "}
          {!retry && <button className="underline" type="button" onClick={() => review.refetch()}>Retry review</button>}</div>}
        {review.data && <><VersionChanges review={review.data} />
          {review.data.cashbackTransitions?.length > 0 && <ul className="list-disc pl-5 text-sm">
            {review.data.cashbackTransitions.map(row => <li key={`${row.serviceId}:${row.operatorId}`}>
              {row.serviceName} / {row.operatorName} ({row.versions.map(version => version === "draft" ? "saved changes" : version).join(", ")})
            </li>)}
          </ul>}
          {review.data.blocker && <p role="alert" className="scheme-feedback scheme-feedback--error">{review.data.blocker}</p>}</>}
        {errorNotice}
        <div className="scheme-form__actions">
          <button className="scheme-button scheme-button--secondary" type="button" disabled={busy} onClick={() => setDialog(null)}>Close</button>
          <button className="scheme-button scheme-button--primary" type="button" disabled={disabled || error?.stale || review.isError || review.isFetching || !review.data?.token}
            onClick={() => submit({ method: "POST", url: `${versionPath}/publish`, body: { reviewToken: review.data.token } })}>Confirm publication</button>
        </div>
      </div>
    </FormDialog>}
    {dialog?.type === "activate-standard" && <ConfirmModal title="Activate the five standard operators?" description="This changes the gateway mappings across all schemes, retires previous methods for this gateway only, and checks every affected published scheme and the provider policy. Existing transactions and pricing history are preserved." confirmLabel="Activate operators" onCancel={() => setDialog(null)} onConfirm={activateStandardOperators} />}
    {dialog?.type === "reload" && <ConfirmModal title="Reload saved configuration?" description="Any unsaved edits will be discarded."
      confirmLabel="Reload configuration" onCancel={() => setDialog(null)} onConfirm={reloadConfiguration} />}
    {blocker.state === "blocked" && !busy && <ConfirmModal title="Discard unsaved pricing changes?"
      description="Leaving this page will discard your edits." confirmLabel="Discard changes" tone="danger"
      onCancel={blocker.reset} onConfirm={blocker.proceed} />}
  </section>;
}
