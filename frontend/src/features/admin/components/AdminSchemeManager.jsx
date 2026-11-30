import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Copy, Plus, Search } from "lucide-react";
import { Link, matchPath, Navigate, useBlocker, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import ConfirmModal from "../../../components/feedback/ConfirmModal";
import FormDialog from "../../../components/workspace/FormDialog";
import { loadAddSchemeServiceModal } from "../adminPageLoaders";
import { refreshAdminQueries } from "../adminQueryClient";
import CreateSchemeModal from "../modals/CreateSchemeModal";
import { readSchemeManager, schemeManagerError, schemeQueryId, writeSchemeManager } from "../services/schemeManagerApi";
import { affectsSchemeRead, schemeReadKey as resourceKey } from "../services/schemeQueryKeys";
import { integrationLabel } from "../services/serviceCatalogueOptions";
import SchemeCustomerPanel from "./SchemeCustomerPanel";
import SchemePricingEditor from "./SchemePricingEditor";
import SchemePricingSimulator from "./SchemePricingSimulator";
import "./schemeManager.css";

const PAGE_SIZE = 10;

function useSchemePrefetch() {
  const client = useQueryClient();
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  return path => {
    const cancel = () => clearTimeout(timer.current);
    const schedule = () => {
      cancel();
      if (!navigator.onLine || navigator.connection?.saveData || /2g/.test(navigator.connection?.effectiveType ?? "")) return;
      timer.current = setTimeout(() => {
        void client.prefetchQuery({ queryKey: resourceKey(path), queryFn: ({ signal }) => readSchemeManager(path, signal) });
      }, 120);
    };
    return { onPointerEnter: schedule, onFocus: schedule, onPointerLeave: cancel, onBlur: cancel };
  };
}

function useResource(path, { editing = false } = {}) {
  const { data, error, isPending, dataUpdatedAt, isFetching, isStale, isFetchedAfterMount } = useQuery({
    queryKey: resourceKey(path),
    queryFn: ({ signal }) => readSchemeManager(path, signal),
    enabled: Boolean(path),
    refetchOnWindowFocus: !editing,
    refetchOnReconnect: !editing,
  });
  // Refresh stale editor data before initializing the form, then leave its local edits alone.
  if (editing && isStale && isFetching && !isFetchedAfterMount) return { loading: true };
  return { data, error: error && schemeManagerError(error), loading: isPending, dataUpdatedAt };
}

function useWriteScheme() {
  const client = useQueryClient();
  return async (method, path, body) => {
    const result = await writeSchemeManager(method, path, body);
    await refreshAdminQueries(client, {
      predicate: ({ queryKey }) => affectsSchemeRead(path, queryKey),
      refetchType: path.endsWith("/draft") ? "none" : "active",
    });
    return result;
  };
}

function usePageActive() {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  return active;
}

function PageState({ resource, empty, children }) {
  if (!resource || (resource.loading && !resource.data)) return <div className="scheme-manager__surface scheme-loading" role="status">Loading…</div>;
  if (resource.error) return <div className="scheme-feedback scheme-feedback--error" role="alert">{resource.error}</div>;
  const items = Array.isArray(resource.data) ? resource.data : resource.data?.items;
  if (empty && items?.length === 0) return <div className="scheme-manager__surface scheme-empty" role="status">{empty}</div>;
  return children(resource.data);
}

function Breadcrumbs({ items }) {
  return <nav className="scheme-breadcrumbs" aria-label="Breadcrumb">
    {items.map((item, index) => <span className="contents" key={item.label}>
      {index > 0 && <ChevronRight size={13} aria-hidden="true" />}
      {item.to ? <Link to={item.to}>{item.label}</Link> : <span aria-current="page">{item.label}</span>}
    </span>)}
  </nav>;
}

function Header({ title, subtitle, breadcrumbs, backTo, action }) {
  return <>
    <Breadcrumbs items={breadcrumbs} />
    <header className="scheme-manager__header">
      <div>
        {backTo && <Link className="scheme-breadcrumbs mb-2" to={backTo}><ArrowLeft size={15} /> Back</Link>}
        <h1 className="text-2xl font-semibold">{title}</h1>
        {subtitle && <p className="scheme-manager__subtitle mt-1 text-sm">{subtitle}</p>}
      </div>
      {action}
    </header>
  </>;
}

function Feedback({ value, clear }) {
  if (!value) return null;
  return <div className={`scheme-feedback ${value.error ? "scheme-feedback--error" : "scheme-feedback--success"}`}
    role={value.error ? "alert" : "status"} onClick={clear}>{value.message}</div>;
}

function Pager({ pagination, onChange }) {
  if (!pagination || (!pagination.offset && pagination.total <= pagination.limit)) return null;
  const first = pagination.total ? pagination.offset + 1 : 0;
  const last = Math.min(pagination.offset + pagination.limit, pagination.total);
  return <div className="scheme-manager__pager"><span>Showing {first}–{last} of {pagination.total}</span><div className="flex gap-2">
    <button className="scheme-button scheme-button--secondary" type="button" disabled={pagination.offset === 0}
      onClick={() => onChange(Math.max(0, pagination.offset - pagination.limit))}>Previous</button>
    <button className="scheme-button scheme-button--secondary" type="button" disabled={pagination.offset + pagination.limit >= pagination.total}
      onClick={() => onChange(pagination.offset + pagination.limit)}>Next</button>
  </div></div>;
}

const schemeVersionPath = (schemeId, versionId) => `/${schemeId}/versions/${versionId}`;

function SchemeActions({ schemeId }) {
  const base = `/admin/schemes/${schemeId}`;
  return <details className="scheme-actions">
    <summary className="scheme-button scheme-button--secondary">More actions</summary>
    <div className="scheme-manager__surface scheme-actions__menu">
      <Link to={`${base}/default`}>Default scheme</Link>
      <Link to={`${base}/versions`}>Version history</Link>
      <Link to={`${base}/audit`}>Audit history</Link>
    </div>
  </details>;
}

function SchemeSearch({ search, params, setParams }) {
  const [value, setValue] = useState(search);
  const [previousSearch, setPreviousSearch] = useState(search);
  if (search !== previousSearch) {
    setPreviousSearch(search);
    setValue(search);
  }
  useEffect(() => {
    const normalized = value.trim();
    if (normalized === search) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (normalized) next.set("search", normalized); else next.delete("search");
      next.delete("offset"); setParams(next, { replace: true });
    }, 300);
    return () => clearTimeout(timer);
  }, [params, search, setParams, value]);
  return <label className="scheme-field scheme-field--grow">Search by Scheme ID or name<span className="scheme-search">
    <Search aria-hidden="true" className="scheme-search__icon" size={16} />
    <input maxLength={150} value={value} onChange={(event) => setValue(event.target.value)} placeholder="Search schemes" /></span></label>;
}

function SchemeListPage() {
  const [params, setParams] = useSearchParams();
  const write = useWriteScheme();
  const prefetch = useSchemePrefetch();
  const [feedback, setFeedback] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [creating, setCreating] = useState(false);
  const createButton = useRef(null);
  const createFromUrl = params.get("create") === "1";
  const pendingStatus = useRef(false);
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const search = params.get("search") || "";
  const status = ["active", "inactive"].includes(params.get("status")) ? params.get("status") : "all";
  const schemes = useResource(`?limit=${PAGE_SIZE}&offset=${offset}&status=${status}&search=${encodeURIComponent(search)}`);

  function updateFilter(key, value) {
    const next = new URLSearchParams(params);
    if (value && value !== "all" && value !== "0") next.set(key, value); else next.delete(key);
    if (key !== "offset") next.delete("offset");
    setParams(next);
  }

  function closeCreate({ navigating = false } = {}) {
    setCreating(false);
    if (createFromUrl && !navigating) {
      const next = new URLSearchParams(params);
      next.delete("create");
      setParams(next, { replace: true });
    }
  }

  async function toggleStatus() {
    if (!confirm || pendingStatus.current) return;
    pendingStatus.current = true;
    const nextActive = confirm.status !== 1;
    setBusyId(confirm.id); setFeedback(null);
    try {
      await write("POST", `/${confirm.id}/${nextActive ? "activate" : "deactivate"}`);
      setConfirm(null);
      setFeedback({ message: `${confirm.name} is now ${nextActive ? "active" : "inactive"}.` });
    } catch (error) { setConfirm(null); setFeedback({ error: true, message: schemeManagerError(error) }); }
    finally { pendingStatus.current = false; setBusyId(null); }
  }

  return <div className="space-y-4">
    <Header title="Scheme Manager" subtitle="Manage schemes and service pricing." breadcrumbs={[{ label: "Scheme Manager" }]}
      action={<button ref={createButton} type="button" className="scheme-button scheme-button--primary"
        aria-haspopup="dialog" onClick={() => setCreating(true)}><Plus size={16} /> Create Scheme</button>} />
    <Feedback value={feedback} clear={() => setFeedback(null)} />
    <section className="scheme-manager__surface">
      <div className="scheme-manager__toolbar">
        <SchemeSearch search={search} params={params} setParams={setParams} />
        <label className="scheme-field">Status<select value={status} onChange={(event) => updateFilter("status", event.target.value)}>
          <option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
      </div>
      <PageState resource={schemes} empty="No schemes match your search and filter.">{({ items, pagination }) => <>
        <div className="scheme-table-wrap"><table className="scheme-table"><thead><tr><th>Scheme ID</th><th>Scheme Name</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>{items.map((item) => {
            const rowStatus = item.status;
            return <tr key={item.id}><td>{item.id}</td>
            <td><span className="scheme-table__name">{item.name}</span>{item.isDefault === 1 && <span className="scheme-default">Default scheme</span>}</td>
            <td><button type="button" className={`scheme-status scheme-status--${rowStatus === 1 ? "active" : "inactive"}`}
              disabled={busyId === item.id}
              title={item.isDefault === 1 && item.status === 1 ? "Replace the default scheme before deactivating it" : undefined}
              onClick={() => setConfirm({ ...item, status: rowStatus })}>{busyId === item.id ? "Updating…" : rowStatus === 1 ? "Active" : "Inactive"}</button></td>
            <td><Link className="scheme-button scheme-button--primary" to={`/admin/schemes/${item.id}/services`}
              {...prefetch(`/${item.id}/services?limit=${PAGE_SIZE}&offset=0`)}>Manage</Link></td></tr>;
          })}</tbody>
        </table></div><Pager pagination={pagination} onChange={(value) => updateFilter("offset", String(value))} />
      </>}</PageState>
    </section>
    {confirm && <ConfirmModal busy={busyId === confirm.id} tone={confirm.status === 1 ? "danger" : "primary"}
      title={`${confirm.status === 1 ? "Deactivate" : "Activate"} ${confirm.name}?`}
      description={confirm.status === 1 ? "Assigned customers will use the active default scheme until this scheme is reactivated." : "Its original customer assignments will become effective again."}
      confirmLabel={confirm.status === 1 ? "Deactivate Scheme" : "Activate Scheme"} onCancel={() => setConfirm(null)} onConfirm={toggleStatus} />}
    {(creating || createFromUrl) && <CreateSchemeModal returnFocusRef={createButton} onClose={closeCreate}
      onCreated={(created) => {
        closeCreate();
        toast.success(created.status === 0 ? "Inactive scheme created." : "Scheme creation confirmed.");
      }} />}
  </div>;
}

function WorkspaceHeader({ scheme, schemeId, title, subtitle, backTo, children }) {
  return <><Header title={title} subtitle={subtitle}
    breadcrumbs={[{ label: "Scheme Manager", to: "/admin/schemes" }, { label: scheme?.name || "Scheme", to: `/admin/schemes/${schemeId}/services` }, { label: title }]}
    backTo={backTo} action={children} />
    {scheme && <div className="flex flex-wrap items-center gap-2 text-sm"><strong>{scheme.name}</strong>
      <span className={`scheme-state ${scheme.status === 1 ? "scheme-state--configured" : "scheme-state--empty"}`}>{scheme.status === 1 ? "Active" : "Inactive"}</span>
      {scheme.isDefault === 1 && <span className="scheme-default mt-0">Default scheme</span>}</div>}
  </>;
}

function Status({ active }) {
  return <span className={`scheme-status scheme-status--${active ? "active" : "inactive"}`}>
    {active ? "Active" : "Inactive"}
  </span>;
}

function ServiceAvailability({ published, draft, catalogueStatus }) {
  return <div className="scheme-availability">
    <Status active={published === 1} />
    {catalogueStatus !== 1 && <small>Catalogue inactive</small>}
    {draft !== null && draft !== undefined && draft !== published &&
      <small>Draft: {draft === 1 ? "Active" : "Inactive"}</small>}
  </div>;
}

function CopyUuid({ uuid, short = false }) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(uuid);
      setMessage("Copied");
    } catch {
      setMessage("Copy unavailable");
    }
  }
  return <div className="scheme-uuid">
    <code title={uuid}>{short ? `${uuid.slice(0, 8)}…${uuid.slice(-4)}` : uuid}</code>
    <button className="scheme-button scheme-button--secondary" type="button" aria-label={`Copy service UUID ${uuid}`} onClick={copy}>
      <Copy size={15} aria-hidden="true" />{!short && "Copy UUID"}
    </button>
    <span role="status">{message}</span>
  </div>;
}

function ServicesPage({ schemeId }) {
  const [params, setParams] = useSearchParams();
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const prefetch = useSchemePrefetch();
  function setOffset(value) {
    const next = new URLSearchParams(params);
    if (value) next.set("offset", String(value)); else next.delete("offset");
    setParams(next);
  }
  const [adding, setAdding] = useState(false);
  const [AddSchemeServiceModal, setModal] = useState(null);
  const [modalError, setModalError] = useState(false);
  const addButton = useRef(null);
  const services = useResource(`/${schemeId}/services?limit=${PAGE_SIZE}&offset=${offset}`);
  const scheme = services?.data?.scheme;
  function openAddService() {
    setAdding(true);
    if (AddSchemeServiceModal) return;
    setModalError(false);
    void loadAddSchemeServiceModal().then(
      module => setModal(() => module.default),
      () => setModalError(true),
    );
  }
  const closeAddService = () => setAdding(false);
  return <div className="space-y-4">
    <Header title={scheme?.name ?? "Scheme services"} breadcrumbs={[
      { label: "Scheme Manager", to: "/admin/schemes" }, { label: scheme?.name ?? "Scheme" },
    ]} action={scheme && <div className="scheme-header-actions">
      <SchemeActions schemeId={schemeId} />
      <button ref={addButton} type="button" className="scheme-button scheme-button--primary" aria-haspopup="dialog" onClick={openAddService}>
        <Plus size={16} /> Add Service
      </button>
    </div>} />
    {scheme && <div className="scheme-metadata"><span>Scheme ID: {scheme.id}</span><Status active={scheme.status === 1} /></div>}
    {adding && (AddSchemeServiceModal ? <AddSchemeServiceModal schemeId={schemeId} onClose={closeAddService}
      returnFocusRef={addButton} onAdded={() => { closeAddService(); toast.success("Service assignment confirmed."); }} />
      : <FormDialog title="Add Service" close={closeAddService} returnFocusRef={addButton}>
        <div className="scheme-manager__surface scheme-service-modal">
          <h2 className="text-lg font-semibold">Add Service</h2>
          {modalError ? <p role="alert">The service picker could not load. Reload the page and try again.</p>
            : <p role="status">Loading service picker…</p>}
          <div className="scheme-form__actions"><button type="button" autoFocus className="scheme-button scheme-button--secondary"
            onClick={closeAddService}>Close</button></div>
        </div>
      </FormDialog>)}
    <PageState resource={services} empty="No services added. Add an available company service to this scheme.">{({ items, pagination }) =>
      <section className="scheme-manager__surface">
        <div className="scheme-table-wrap"><table className="scheme-table scheme-table--services">
          <thead><tr><th>Service UUID</th><th>Service Name</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>{items.map((item) => <tr key={item.uuid}>
            <td><CopyUuid uuid={item.uuid} short /></td>
            <td className="scheme-table__name">{item.name}</td>
            <td><ServiceAvailability published={item.publishedStatus} draft={item.draftStatus} catalogueStatus={item.catalogueStatus} /></td>
            <td><Link className="scheme-button scheme-button--primary" to={`/admin/schemes/${schemeId}/services/${item.uuid}`}
              {...prefetch(serviceApiPath(schemeId, item.uuid))}>Configure</Link></td>
          </tr>)}</tbody>
        </table></div>
        <Pager pagination={pagination} onChange={setOffset} />
      </section>}
    </PageState>
  </div>;
}

function formatRule(rule) {
  if (!rule) return "Not configured"; if (rule.type === "disabled") return "None"; if (rule.type === "slab") return `${rule.slabs.length} slabs`;
  return rule.type === "flat" ? `₹${rule.value}` : `${rule.value}%`;
}

function serviceApiPath(schemeId, uuid) {
  return `/${schemeId}/services/${uuid}`;
}

function OperatorsPage({ schemeId, uuid }) {
  const write = useWriteScheme();
  const navigate = useNavigate();
  const activePage = usePageActive();
  const client = useQueryClient();
  const path = serviceApiPath(schemeId, uuid);
  const back = `/admin/schemes/${schemeId}/services`;
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const resource = useResource(path);
  const service = resource?.data;
  const version = service?.version;

  async function run(action) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch (error) {
      setFeedback({ error: true, message: schemeManagerError(error) });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function workingDraft() {
    if (version?.status === "draft" && service.status !== null) return version;
    return write("POST", `${path}/draft`);
  }

  function edit(operatorId) {
    run(async () => {
      const draft = await workingDraft();
      if (!activePage.current) return;
      if (draft === version && resource.dataUpdatedAt) {
        const versionKey = resourceKey(`${path}?version=${draft.id}`);
        const cached = client.getQueryState(versionKey);
        if (!cached || (!cached.isInvalidated && cached.dataUpdatedAt < resource.dataUpdatedAt)) {
          const current = client.getQueryState(resourceKey(path));
          if (!current?.isInvalidated) client.setQueryData(versionKey, service, { updatedAt: resource.dataUpdatedAt });
        }
      }
      navigate(`${back}/${uuid}/operators/${operatorId}/pricing?version=${draft.id}`);
    });
  }

  function toggleAvailability() {
    run(async () => {
      const draft = await workingDraft();
      const nextStatus = (service.status ?? service.publishedStatus) === 1 ? 0 : 1;
      await write("PUT", `${schemeVersionPath(schemeId, draft.id)}/services/${uuid}`, { status: nextStatus });
      setFeedback({ message: "Draft availability saved. Publish changes to make it effective." });
    });
  }

  function publish() {
    run(async () => {
      await write("POST", `${schemeVersionPath(schemeId, version.id)}/publish`);
      setFeedback({ message: "Scheme version published." });
    });
  }

  const approved = service?.operators.filter((operator) => operator.approved) ?? [];
  const gatewayConfigured = service?.integration?.status === "configured";
  const canEnable = service?.catalogueStatus === 1 && gatewayConfigured && approved.length > 0 &&
    approved.every((operator) => operator.pricing);
  const enabled = (service?.status ?? service?.publishedStatus) === 1;
  return <div className="space-y-4">
    <Header title={service?.name ?? "Service configuration"} breadcrumbs={[
      { label: "Scheme Manager", to: "/admin/schemes" },
      { label: service?.scheme.name ?? "Scheme", to: back },
      { label: service?.name ?? "Service" },
    ]} />
    <Feedback value={feedback} clear={() => setFeedback(null)} />
    <PageState resource={resource}>{(item) => <>
      <section className="scheme-manager__surface p-4 space-y-3">
        <div className="scheme-metadata"><strong>{item.scheme.name}</strong><span>Scheme ID: {item.scheme.id}</span></div>
        <CopyUuid uuid={item.uuid} />
        <div className="scheme-metadata"><span>Published availability</span>
          <ServiceAvailability published={item.publishedStatus} draft={version?.status === "draft" ? item.status : null}
            catalogueStatus={item.catalogueStatus} />
        </div>
        <p className="scheme-manager__muted text-sm">
          {item.integration?.gatewayCode ? `${item.integration.gatewayCode} · ` : ""}{integrationLabel(item.integration)}
        </p>
        {version?.status === "draft" && <p className="scheme-manager__muted text-sm">Unpublished version {version.versionNumber}</p>}
        <div className="scheme-header-actions">
          <button type="button" className="scheme-button scheme-button--secondary" disabled={busy || (!enabled && !canEnable)}
            onClick={toggleAvailability}>{enabled ? "Disable in Draft" : "Enable in Draft"}</button>
          {version?.status === "draft" && <button type="button" className="scheme-button scheme-button--primary" disabled={busy}
            onClick={publish}>Publish Changes</button>}
        </div>
        {!enabled && !canEnable && item.integration?.status !== "managed_separately" && <p className="scheme-manager__muted text-sm">
          An active catalogue service, a configured gateway and pricing for every approved operator are required to enable availability.
        </p>}
      </section>
      {item.operators.length ? <section className="scheme-manager__surface scheme-table-wrap">
        <table className="scheme-table"><thead><tr><th>Operator Name</th><th>Charge Type</th><th>Charge</th><th>Cashback</th><th>Action</th></tr></thead>
          <tbody>{item.operators.map((operator) => <tr key={operator.id}>
            <td className="scheme-table__name">{operator.name}</td>
            <td className="capitalize">{operator.pricing?.charge?.type ?? "—"}</td>
            <td>{formatRule(operator.pricing?.charge)}</td><td>{formatRule(operator.pricing?.cashback)}</td>
            <td>{operator.approved ? <button type="button" className="scheme-button scheme-button--primary" disabled={busy}
              onClick={() => edit(operator.id)}>Edit Pricing</button> : "Inactive mapping"}</td>
          </tr>)}</tbody>
        </table>
      </section> : <div className="scheme-manager__surface scheme-empty" role="status">This service has no catalogue operator mappings.</div>}
    </>}</PageState>
  </div>;
}

function PricingPage({ schemeId, uuid, operatorId }) {
  const write = useWriteScheme();
  const [params] = useSearchParams();
  const [revision, setRevision] = useState(0); const [feedback, setFeedback] = useState(null); const [busy, setBusy] = useState(false); const [dirty, setDirty] = useState(false);
  const pending = useRef(false);
  const requestedVersion = schemeQueryId(params.get("version"));
  const resource = useResource(`${serviceApiPath(schemeId, uuid)}${requestedVersion ? `?version=${requestedVersion}` : ""}`, { editing: true });
  const service = resource?.data;
  const version = service?.version;
  const versionPath = version && schemeVersionPath(schemeId, version.id);
  const operator = service?.operators.find(({ id }) => id === operatorId);
  const blocker = useBlocker(dirty);
  useEffect(() => {
    if (!dirty) return undefined;
    const unload = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", unload);
    return () => window.removeEventListener("beforeunload", unload);
  }, [dirty]);
  async function save(body) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true); setFeedback(null);
    try { await write("PUT", `${versionPath}/services/${uuid}/operators/${operatorId}/pricing`, body); setDirty(false); setRevision((v) => v + 1); setFeedback({ message: "Configuration saved to the draft. It has not been published." }); return true; }
    catch (error) { setFeedback({ error: true, message: schemeManagerError(error) }); return false; }
    finally { pending.current = false; setBusy(false); }
  }
  async function publish() {
    if (dirty || pending.current) return;
    pending.current = true;
    setBusy(true); setFeedback(null);
    try { await write("POST", `${versionPath}/publish`); setRevision((v) => v + 1); setFeedback({ message: "Pricing version published successfully." }); }
    catch (error) { setFeedback({ error: true, message: schemeManagerError(error) }); } finally { pending.current = false; setBusy(false); }
  }
  const back = `/admin/schemes/${schemeId}/services/${uuid}`;
  return <div className="space-y-4"><WorkspaceHeader scheme={service?.scheme} schemeId={schemeId} title={operator ? `${operator.name} Pricing` : "Pricing Configuration"}
    subtitle={version ? `Version ${version.versionNumber} · ${version.status}${version.status === "draft" ? " · Unpublished changes" : ""}` : "Loading pricing version…"} backTo={back} />
    {blocker.state === "blocked" && <ConfirmModal title="Discard unsaved pricing changes?"
      description="Leaving this page will discard your edits." confirmLabel="Discard Changes" tone="danger"
      onCancel={blocker.reset} onConfirm={blocker.proceed} />}
    <Feedback value={feedback} clear={() => setFeedback(null)} />
    <PageState resource={resource}>{() => operator ? <div className="scheme-pricing-grid">
      <SchemePricingEditor key={`${version?.id}:${revision}`} operator={operator} editable={version?.status === "draft" && service.status !== null && operator.approved} busy={busy} onSave={save} onDirtyChange={setDirty} />
      <div className="space-y-4"><SchemePricingSimulator serviceId={service.serviceId} operatorId={operatorId} />
        {version?.status === "draft" && <section className="scheme-manager__surface p-4 space-y-3"><h2 className="font-semibold">Publish Changes</h2>
          <p className="scheme-manager__muted text-sm">Publishing validates and locks the complete scheme version. Saved drafts are never published automatically.</p>
          <button className="scheme-button scheme-button--primary" disabled={busy || dirty} onClick={publish}>Publish Changes</button>
          {dirty && <p className="text-xs text-amber-700">Save this configuration before publishing.</p>}</section>}
      </div></div> : <p role="alert">Operator mapping was not found.</p>}</PageState>
  </div>;
}

function SecondaryPage({ schemeId, section }) {
  const write = useWriteScheme();
  const [params, setParams] = useSearchParams();
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const [feedback, setFeedback] = useState(null);
  function setOffset(value) {
    const next = new URLSearchParams(params);
    if (value) next.set("offset", String(value)); else next.delete("offset");
    setParams(next);
  }
  const [confirmDefault, setConfirmDefault] = useState(false); const [busy, setBusy] = useState(false);
  const pendingDefault = useRef(false);
  const scheme = useResource(`/${schemeId}`);
  const path = section === "customers" ? `/${schemeId}/customers?limit=${PAGE_SIZE}&offset=${offset}` : section === "versions" ? `/${schemeId}/versions?limit=${PAGE_SIZE}&offset=${offset}` : section === "audit" ? `/${schemeId}/audit?limit=${PAGE_SIZE}&offset=${offset}` : null;
  const resource = useResource(path);
  const titles = { customers: "Assigned Customers", default: "Default Scheme Management", versions: "Version History", audit: "Audit History" };
  async function makeDefault() {
    if (pendingDefault.current) return;
    pendingDefault.current = true;
    setBusy(true);
    try { await write("PUT", `/${schemeId}/default`); setConfirmDefault(false); setFeedback({ message: "Default scheme updated atomically." }); }
    catch (error) { setConfirmDefault(false); setFeedback({ error: true, message: schemeManagerError(error) }); } finally { pendingDefault.current = false; setBusy(false); }
  }
  return <div className="space-y-4"><WorkspaceHeader scheme={scheme?.data} schemeId={schemeId} title={titles[section]} backTo={`/admin/schemes/${schemeId}/services`}
    subtitle={section === "customers" ? "Review assigned and effective schemes or assign additional customers." : undefined} />
    <Feedback value={feedback} clear={() => setFeedback(null)} />
    {section === "default" ? <PageState resource={scheme}>{(item) => <section className="scheme-manager__surface p-5 space-y-3"><h2 className="font-semibold">Default fallback scheme</h2>
      <p className="scheme-manager__muted text-sm">The active default is used for new registrations and whenever an assigned scheme is inactive.</p>
      {item.isDefault === 1 ? <span className="scheme-state scheme-state--configured">Current default</span> : <button className="scheme-button scheme-button--primary" disabled={item.status !== 1} onClick={() => setConfirmDefault(true)}>Make Default Scheme</button>}
      {item.status !== 1 && <p className="scheme-feedback scheme-feedback--error">Activate this scheme before making it the default.</p>}</section>}</PageState> :
      <PageState resource={resource} empty={section === "customers" ? "No customers are directly assigned to this scheme." : `No ${titles[section].toLowerCase()} is available.`}>{({ items, pagination }) => <>
        <section className="scheme-manager__surface scheme-table-wrap"><table className="scheme-table"><thead><tr>{section === "customers" ? <><th>Customer</th><th>Status</th><th>Effective Scheme</th></> : section === "versions" ? <><th>Version</th><th>Status</th><th>Published</th></> : <><th>Event</th><th>Administrator</th><th>Date</th></>}</tr></thead>
          <tbody>{items.map((item) => <tr key={item.id}>{section === "customers" ? <><td><span className="scheme-table__name">{item.name}</span><span className="scheme-manager__muted block text-xs">{item.email}</span></td><td>{item.status}</td><td>{item.effectiveSchemeName}{item.resolutionSource === "default" && <span className="block text-xs text-amber-700">Default fallback</span>}</td></> : section === "versions" ? <><td>Version {item.versionNumber}</td><td><span className={`scheme-state scheme-state--${item.status === "published" ? "configured" : item.status === "draft" ? "partial" : "empty"}`}>{item.status}</span></td><td>{item.publishedAt ? new Date(item.publishedAt).toLocaleString() : "—"}</td></> : <><td>{item.action.replaceAll("_", " ").toLowerCase()}</td><td>{item.administratorName}</td><td>{new Date(Number(item.createdAt) * 1000).toLocaleString()}</td></>}</tr>)}</tbody></table></section>
        <Pager pagination={pagination} onChange={setOffset} /></>}</PageState>}
    {section === "customers" && <SchemeCustomerPanel scheme={scheme?.data} />}
    {confirmDefault && <ConfirmModal title="Replace the default scheme?" description="This change is atomic. New registrations and inactive-scheme fallback will immediately use this scheme."
      confirmLabel="Make Default" busy={busy} onCancel={() => setConfirmDefault(false)} onConfirm={makeDefault} />}
  </div>;
}

export default function AdminSchemeManager() {
  const { pathname, search } = useLocation();
  const pricing = matchPath("/admin/schemes/:schemeId/services/:uuid/operators/:operatorId/pricing", pathname);
  const operators = matchPath("/admin/schemes/:schemeId/services/:uuid", pathname);
  const services = matchPath("/admin/schemes/:schemeId/services", pathname);
  const secondary = matchPath("/admin/schemes/:schemeId/:section", pathname);
  let page;
  if (pathname === "/admin/schemes") page = <SchemeListPage />;
  else if (matchPath("/admin/schemes/create", pathname)) {
    const params = new URLSearchParams(search);
    params.set("create", "1");
    page = <Navigate to={{ pathname: "/admin/schemes", search: `?${params}` }} replace />;
  }
  else if (pricing) page = <PricingPage key={pathname} {...pricing.params} />;
  else if (operators) page = <OperatorsPage key={pathname} {...operators.params} />;
  else if (services) page = <ServicesPage key={pathname} {...services.params} />;
  else if (secondary && ["customers", "default", "versions", "audit"].includes(secondary.params.section)) page = <SecondaryPage key={pathname} {...secondary.params} />;
  else page = <Navigate to="/admin/schemes" replace />;
  return <main className="scheme-manager admin-glass-workview mx-auto max-w-7xl space-y-4 pb-8">{page}</main>;
}
