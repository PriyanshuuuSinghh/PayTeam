import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useReadApi, refreshAdminData } from "../../../hooks/useReadApi.js";
import { ArrowLeft, ChevronRight, Plus, Search } from "lucide-react";
import {
  Link,
  matchPath,
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { toast } from "sonner";
import ConfirmModal from "../../../components/feedback/ConfirmModal";
import FormDialog from "../../../components/workspace/FormDialog";
import { loadAddSchemeServiceModal } from "../adminPageLoaders";
import CreateSchemeModal from "../modals/CreateSchemeModal";
import {
  readSchemeManager,
  schemeManagerError,
  schemeQueryId,
  writeSchemeManager,
} from "../services/schemeManagerApi";
import SchemeCustomerPanel from "./SchemeCustomerPanel";
import SchemeServiceStatusDialog from "./SchemeServiceStatusDialog";
import SkeuomorphicToggle from "./SkeuomorphicToggle";
import "./schemeManager.css";

const PAGE_SIZE = 10;
const ServicePricingWorkspace = lazy(() => import("./ServicePricingWorkspace"));

function useResource(path) {
  const result = useReadApi({
    key: ["scheme", path],
    load: ({ signal }) => readSchemeManager(path, signal),
    enabled: Boolean(path),
    group: "schemes",
  });

  return {
    ...result,
    error: result.error && schemeManagerError(result.error),
  };
}

async function writeScheme(method, path, body) {
  const result = await writeSchemeManager(method, path, body);
  const lifecycle = /\/(?:default|activate|deactivate)$/.test(path);
  await refreshAdminData(...(lifecycle ? ["schemes", "scheme-assignments"] : ["schemes"]));
  return result;
}

function PageState({ resource, empty, children }) {
  if (!resource || (!resource.data && !resource.error))
    return (
      <div className="scheme-manager__surface scheme-loading" role="status">
        Loading…
      </div>
    );
  if (resource.error)
    return (
      <div className="scheme-feedback scheme-feedback--error" role="alert">
        {resource.error}
      </div>
    );
  const items = Array.isArray(resource.data) ? resource.data : resource.data?.items;
  if (empty && items?.length === 0)
    return (
      <div className="scheme-manager__surface scheme-empty" role="status">
        {empty}
      </div>
    );
  return children(resource.data);
}

function Breadcrumbs({ items }) {
  return (
    <nav className="scheme-breadcrumbs" aria-label="Breadcrumb">
      {items.map((item, index) => (
        <span className="contents" key={item.label}>
          {index > 0 && <ChevronRight size={13} aria-hidden="true" />}
          {item.to ? (
            <Link to={item.to} state={item.state}>
              {item.label}
            </Link>
          ) : (
            <span aria-current="page">{item.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

function BackButton({ to, state }) {
  const navigate = useNavigate();
  const location = useLocation();
  const content = (
    <>
      <span className="w-full text-center transition-opacity duration-500 group-hover:opacity-0">
        Back
      </span>
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 z-10 grid w-9 place-items-center bg-primary-foreground/15 transition-all duration-500 group-hover:w-full"
      >
        <ArrowLeft className="opacity-60" size={16} strokeWidth={2} />
      </span>
    </>
  );
  const className =
    "scheme-button scheme-button--secondary group relative w-[132px] overflow-hidden";

  return to ? (
    <Link to={to} state={state} className={className}>
      {content}
    </Link>
  ) : (
    <button
      type="button"
      className={className}
      onClick={() => navigate(location.key === "default" ? "/admin" : -1)}
    >
      {content}
    </button>
  );
}

function Header({ title, subtitle, breadcrumbs = [], backTo, action }) {
  return (
    <>
      {breadcrumbs.length > 0 && <Breadcrumbs items={breadcrumbs} />}
      <header className="scheme-manager__header">
        <div className="flex flex-wrap items-center gap-3">
          <BackButton to={backTo} />
          <div>
            <h1 className="text-2xl font-semibold">{title}</h1>
            {subtitle && <p className="scheme-manager__subtitle mt-1 text-sm">{subtitle}</p>}
          </div>
        </div>
        {action}
      </header>
    </>
  );
}

function Feedback({ value, clear }) {
  if (!value) return null;
  return (
    <div
      className={`scheme-feedback ${value.error ? "scheme-feedback--error" : "scheme-feedback--success"}`}
      role={value.error ? "alert" : "status"}
      onClick={clear}
    >
      {value.message}
    </div>
  );
}

function Pager({ pagination, onChange }) {
  if (!pagination || (!pagination.offset && pagination.total <= pagination.limit)) return null;
  const first = pagination.total ? pagination.offset + 1 : 0;
  const last = Math.min(pagination.offset + pagination.limit, pagination.total);
  return (
    <div className="scheme-manager__pager">
      <span>
        Showing {first}–{last} of {pagination.total}
      </span>
      <div className="flex gap-2">
        <button
          className="scheme-button scheme-button--secondary"
          type="button"
          disabled={pagination.offset === 0}
          onClick={() => onChange(Math.max(0, pagination.offset - pagination.limit))}
        >
          Previous
        </button>
        <button
          className="scheme-button scheme-button--secondary"
          type="button"
          disabled={pagination.offset + pagination.limit >= pagination.total}
          onClick={() => onChange(pagination.offset + pagination.limit)}
        >
          Next
        </button>
      </div>
    </div>
  );
}

function schemeServicesHref(schemeId, offset) {
  const path = `/admin/schemes/${schemeId}/services`;
  return Number.isInteger(offset) && offset > 0 && offset <= 100_000
    ? `${path}?offset=${offset}`
    : path;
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
      if (normalized) next.set("search", normalized);
      else next.delete("search");
      next.delete("offset");
      setParams(next, { replace: true });
    }, 300);
    return () => clearTimeout(timer);
  }, [params, search, setParams, value]);
  return (
    <label className="scheme-field scheme-field--grow">
      Search by Scheme ID or name
      <span className="scheme-search">
        <Search aria-hidden="true" className="scheme-search__icon" size={16} />
        <input
          maxLength={150}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Search schemes"
        />
      </span>
    </label>
  );
}

function SchemeListPage() {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const [feedback, setFeedback] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [creating, setCreating] = useState(false);
  const createButton = useRef(null);
  const createFromUrl = params.get("create") === "1";
  const pendingStatus = useRef(false);
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const search = params.get("search") || "";
  const status = ["active", "inactive"].includes(params.get("status"))
    ? params.get("status")
    : "all";
  const schemes = useResource(
    `?limit=${PAGE_SIZE}&offset=${offset}&status=${status}&search=${encodeURIComponent(search)}`,
  );

  function updateFilter(key, value) {
    const next = new URLSearchParams(params);
    if (value && value !== "all" && value !== "0") next.set(key, value);
    else next.delete(key);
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
    setBusyId(confirm.id);
    setFeedback(null);
    try {
      await writeScheme("POST", `/${confirm.id}/${nextActive ? "activate" : "deactivate"}`);
      setConfirm(null);
      setFeedback({ message: `${confirm.name} is now ${nextActive ? "active" : "inactive"}.` });
    } catch (error) {
      setConfirm(null);
      setFeedback({ error: true, message: schemeManagerError(error) });
    } finally {
      pendingStatus.current = false;
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <Header
        title="Scheme Manager"
        action={
          <button
            ref={createButton}
            type="button"
            className="scheme-button scheme-button--primary"
            aria-haspopup="dialog"
            onClick={() => setCreating(true)}
          >
            <Plus size={16} /> Create Scheme
          </button>
        }
      />
      <Feedback value={feedback} clear={() => setFeedback(null)} />
      <section className="scheme-manager__surface">
        <div className="scheme-manager__toolbar">
          <SchemeSearch search={search} params={params} setParams={setParams} />
          <label className="scheme-field">
            Status
            <select value={status} onChange={(event) => updateFilter("status", event.target.value)}>
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
        </div>
        <PageState resource={schemes} empty="No schemes match your search and filter.">
          {({ items, pagination }) => (
            <>
              <div className="scheme-table-wrap">
                <table className="scheme-table scheme-table--schemes">
                  <thead>
                    <tr>
                      <th>Scheme ID</th>
                      <th>Scheme</th>
                      <th>Status</th>
                      <th>Manage</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => {
                      const rowStatus = item.status;
                      return (
                        <tr key={item.id}>
                          <td>{item.id}</td>
                          <td className="scheme-table__name-cell">
                            <span className="scheme-table__name">{item.name}</span>
                            {item.isDefault === 1 && (
                              <span className="scheme-default">Default scheme</span>
                            )}
                          </td>
                          <td>
                            <div className="scheme-status-control">
                              <SkeuomorphicToggle
                                checked={rowStatus === 1}
                                onChange={() => setConfirm({ ...item, status: rowStatus })}
                                disabled={busyId === item.id}
                                label={`${rowStatus === 1 ? "Deactivate" : "Activate"} ${item.name}`}
                                title={
                                  item.isDefault === 1 && item.status === 1
                                    ? "Replace the default scheme before deactivating it"
                                    : `${rowStatus === 1 ? "Deactivate" : "Activate"} scheme`
                                }
                              />
                              <span
                                className={`scheme-status-badge scheme-status-badge--${rowStatus === 1 ? "active" : "inactive"}`}
                                aria-live="polite"
                              >
                                <span className="scheme-status-badge__dot" aria-hidden="true" />
                                {busyId === item.id
                                  ? "Updating"
                                  : rowStatus === 1
                                    ? "Active"
                                    : "Inactive"}
                              </span>
                            </div>
                          </td>
                          <td>
                            <Link
                              className="scheme-button scheme-button--primary"
                              to={`/admin/schemes/${item.id}/services`}
                              state={{ fromList: location.search }}
                            >
                              Manage
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pager
                pagination={pagination}
                onChange={(value) => updateFilter("offset", String(value))}
              />
            </>
          )}
        </PageState>
      </section>
      {confirm && (
        <ConfirmModal
          busy={busyId === confirm.id}
          tone={confirm.status === 1 ? "danger" : "primary"}
          title={`${confirm.status === 1 ? "Deactivate" : "Activate"} ${confirm.name}?`}
          description={
            confirm.status === 1
              ? "Assigned customers will use the active default scheme until this scheme is reactivated."
              : "Its original customer assignments will become effective again."
          }
          confirmLabel={confirm.status === 1 ? "Deactivate Scheme" : "Activate Scheme"}
          onCancel={() => setConfirm(null)}
          onConfirm={toggleStatus}
        />
      )}
      {(creating || createFromUrl) && (
        <CreateSchemeModal
          returnFocusRef={createButton}
          onClose={closeCreate}
          onCreated={(created) => {
            closeCreate();
            toast.success(
              created.status === 0 ? "Inactive scheme created." : "Scheme creation confirmed.",
            );
          }}
        />
      )}
    </div>
  );
}

function WorkspaceHeader({
  scheme,
  schemeId,
  title,
  subtitle,
  backTo,
  schemeServicesHref = `/admin/schemes/${schemeId}/services`,
  children,
}) {
  return (
    <>
      <Header
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: "Scheme Manager", to: "/admin/schemes" },
          { label: scheme?.name || "Scheme", to: schemeServicesHref },
          { label: title },
        ]}
        backTo={backTo}
        action={children}
      />
      {scheme && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <strong>{scheme.name}</strong>
          <span
            className={`scheme-state ${scheme.status === 1 ? "scheme-state--configured" : "scheme-state--empty"}`}
          >
            {scheme.status === 1 ? "Active" : "Inactive"}
          </span>
          {scheme.isDefault === 1 && <span className="scheme-default mt-0">Default scheme</span>}
        </div>
      )}
    </>
  );
}

function ServiceAvailability({ published, catalogueStatus, name, onChange, pending, locked }) {
  const active = Number(published) === 1;
  const status = active ? "Active" : "Inactive";
  return (
    <div className="scheme-availability">
      <SkeuomorphicToggle
        checked={active}
        onChange={onChange}
        disabled={pending || locked || !onChange}
        label={`${name}: ${status}. ${active ? "Deactivate" : "Activate"} service`}
        title={pending ? `Updating ${name}…` : `${active ? "Deactivate" : "Activate"} ${name}`}
      />
      {pending && <small role="status">Updating…</small>}
      {active && catalogueStatus !== 1 && <small>Catalogue inactive</small>}
    </div>
  );
}

function ServicesPage({ schemeId }) {
  const { state } = useLocation();
  const [params, setParams] = useSearchParams();
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  function setOffset(value) {
    const next = new URLSearchParams(params);
    if (value) next.set("offset", String(value));
    else next.delete("offset");
    setParams(next);
  }
  const [adding, setAdding] = useState(false);
  const [AddSchemeServiceModal, setModal] = useState(null);
  const [modalError, setModalError] = useState(false);
  const [statusDialog, setStatusDialog] = useState(null);
  const [pendingStatus, setPendingStatus] = useState(null);
  const [statusError, setStatusError] = useState("");
  const addButton = useRef(null);
  const statusTrigger = useRef(null);
  const services = useResource(`/${schemeId}/services?limit=${PAGE_SIZE}&offset=${offset}`);
  const scheme = services?.data?.scheme;
  const draft = services.data?.draft;
  async function changeStatus(item) {
    if (pendingStatus || item.statusRevision == null) return;
    const next = Number(item.liveStatus) === 1 ? 0 : 1;
    setPendingStatus(item.uuid);
    setStatusError("");
    try {
      const result = await writeScheme("PUT", `/${schemeId}/services/${item.uuid}/availability`, {
        status: next,
        revision: item.statusRevision,
      });
      if (result?.uuid !== item.uuid || result.status !== next)
        throw new Error("Status update could not be confirmed.");
      toast.success(`${item.name} ${next ? "activated" : "deactivated"}.`);
    } catch (failure) {
      setStatusError(schemeManagerError(failure));
    } finally {
      setPendingStatus(null);
    }
  }
  function openStatus(event, dialog) {
    statusTrigger.current = event.currentTarget;
    setStatusDialog(dialog);
  }
  function openAddService() {
    setAdding(true);
    if (AddSchemeServiceModal) return;
    setModalError(false);
    void loadAddSchemeServiceModal().then(
      (module) => setModal(() => module.default),
      () => setModalError(true),
    );
  }
  const closeAddService = () => setAdding(false);
  return (
    <div className="space-y-4">
      <Header
        title={scheme ? `${scheme.name} (${scheme.id})` : "Manage Scheme"}
        backTo={"/admin/schemes" + (state?.fromList ?? "")}
        breadcrumbs={[
          { label: "Scheme Manager", to: "/admin/schemes" + (state?.fromList ?? "") },
          { label: "Manage Scheme" },
        ]}
        action={
          scheme && (
            <button
              ref={addButton}
              type="button"
              className="scheme-button scheme-button--primary"
              aria-haspopup="dialog"
              onClick={openAddService}
            >
              <Plus size={16} /> Add Service
            </button>
          )
        }
      />
      {adding &&
        (AddSchemeServiceModal ? (
          <AddSchemeServiceModal
            schemeId={schemeId}
            onClose={closeAddService}
            returnFocusRef={addButton}
            onAdded={() => {
              closeAddService();
              toast.success("Service assignment confirmed.");
            }}
          />
        ) : (
          <FormDialog title="Add Service" close={closeAddService} returnFocusRef={addButton}>
            <div className="scheme-manager__surface scheme-service-modal">
              <h2 className="text-lg font-semibold">Add Service</h2>
              {modalError ? (
                <p role="alert">
                  The service picker could not load. Reload the page and try again.
                </p>
              ) : (
                <p role="status">Loading service picker…</p>
              )}
              <div className="scheme-form__actions">
                <button
                  type="button"
                  autoFocus
                  className="scheme-button scheme-button--secondary"
                  onClick={closeAddService}
                >
                  Close
                </button>
              </div>
            </div>
          </FormDialog>
        ))}
      {statusDialog && (
        <SchemeServiceStatusDialog
          schemeId={schemeId}
          dialog={statusDialog}
          close={() => setStatusDialog(null)}
          returnFocusRef={statusTrigger}
        />
      )}
      {statusError && (
        <p role="alert" className="scheme-feedback scheme-feedback--error">
          {statusError}
        </p>
      )}
      <PageState
        resource={services}
        empty="No services added. Add an available company service to this scheme."
      >
        {({ items, pagination }) => (
          <section className="scheme-manager__surface scheme-manager__surface--services">
            {draft && (
              <div className="flex flex-wrap items-center justify-end gap-2 p-3">
                <span className="scheme-manager__muted text-sm">
                  Pricing draft {draft.versionNumber}
                </span>
                <button
                  type="button"
                  className="scheme-button scheme-button--primary"
                  aria-haspopup="dialog"
                  onClick={(event) => openStatus(event, { versionId: draft.id })}
                >
                  Review and Publish Pricing
                </button>
              </div>
            )}
            <div className="scheme-table-wrap">
              <table className="scheme-table scheme-table--services">
                <thead>
                  <tr>
                    <th>Service Name</th>
                    <th>Status</th>
                    <th>Configure</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const path = `/admin/schemes/${schemeId}/services/${item.uuid}`;
                    const navigation = { servicesOffset: offset, fromList: state?.fromList };
                    return (
                      <tr key={item.uuid}>
                        <td className="scheme-table__name">{item.name}</td>
                        <td>
                          <ServiceAvailability
                            published={item.liveStatus}
                            catalogueStatus={item.catalogueStatus}
                            name={item.name}
                            pending={pendingStatus === item.uuid}
                            locked={pendingStatus !== null}
                            onChange={
                              item.statusRevision == null || item.liveStatus == null
                                ? undefined
                                : () => void changeStatus(item)
                            }
                          />
                        </td>
                        <td>
                          <Link
                            className="scheme-button scheme-button--primary"
                            to={path}
                            state={navigation}
                          >
                            Configure
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pager pagination={pagination} onChange={setOffset} />
          </section>
        )}
      </PageState>
    </div>
  );
}

function serviceApiPath(schemeId, uuid) {
  return `/${schemeId}/services/${uuid}`;
}

function SchemeServicePage({ schemeId, uuid }) {
  const { state } = useLocation();
  const [params] = useSearchParams();
  const version = schemeQueryId(params.get("version"));
  const basePath = serviceApiPath(schemeId, uuid);
  const path = basePath + (version ? `?version=${version}` : "");
  const resource = useResource(path);
  const { data: service } = resource;
  const back = schemeServicesHref(schemeId, state?.servicesOffset);
  return (
    <div className="space-y-4">
      <BackButton to={back} state={{ fromList: state?.fromList }} />
      <Breadcrumbs
        items={[
          { label: "Scheme Manager", to: "/admin/schemes" + (state?.fromList ?? "") },
          { label: "Manage Scheme", to: back, state: { fromList: state?.fromList } },
          { label: "Configure Service" },
        ]}
      />
      {!service && <h1 className="text-2xl font-semibold">Configure Service</h1>}
      {service && resource.error && (
        <p role="alert" className="scheme-feedback scheme-feedback--error">
          {resource.error}
        </p>
      )}
      <PageState resource={service ? { ...resource, error: null } : resource}>
        {(item) => (
          <>
            <Suspense
              fallback={
                <p className="scheme-manager__surface scheme-loading" role="status">
                  Loading pricing workspace…
                </p>
              }
            >
              <ServicePricingWorkspace
                key={path}
                service={item}
                path={basePath}
                historical={Boolean(version)}
                reloadService={resource.refresh}
                updateService={resource.replaceData}
              />
            </Suspense>
          </>
        )}
      </PageState>
    </div>
  );
}

function SecondaryPage({ schemeId, section }) {
  const { state } = useLocation();
  const [params, setParams] = useSearchParams();
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const servicesHref = schemeServicesHref(schemeId, state?.servicesOffset);
  const [feedback, setFeedback] = useState(null);
  function setOffset(value) {
    const next = new URLSearchParams(params);
    if (value) next.set("offset", String(value));
    else next.delete("offset");
    setParams(next, { state });
  }
  const [confirmDefault, setConfirmDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const pendingDefault = useRef(false);
  const scheme = useResource(`/${schemeId}`);
  const path =
    section === "customers"
      ? `/${schemeId}/customers?limit=${PAGE_SIZE}&offset=${offset}`
      : section === "versions"
        ? `/${schemeId}/versions?limit=${PAGE_SIZE}&offset=${offset}`
        : section === "audit"
          ? `/${schemeId}/audit?limit=${PAGE_SIZE}&offset=${offset}`
          : null;
  const resource = useResource(path);
  const titles = {
    customers: "Assigned Customers",
    default: "Default Scheme Management",
    versions: "Version History",
    audit: "Audit History",
  };
  async function makeDefault() {
    if (pendingDefault.current) return;
    pendingDefault.current = true;
    setBusy(true);
    try {
      await writeScheme("PUT", `/${schemeId}/default`);
      setConfirmDefault(false);
      setFeedback({ message: "Default scheme updated atomically." });
    } catch (error) {
      setConfirmDefault(false);
      setFeedback({ error: true, message: schemeManagerError(error) });
    } finally {
      pendingDefault.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <WorkspaceHeader
        scheme={scheme?.data}
        schemeId={schemeId}
        title={titles[section]}
        backTo={
          typeof state?.fromList === "string" ? "/admin/schemes" + state.fromList : servicesHref
        }
        schemeServicesHref={servicesHref}
        subtitle={
          section === "customers"
            ? "Review assigned and effective schemes or assign additional customers."
            : undefined
        }
      />
      <Feedback value={feedback} clear={() => setFeedback(null)} />
      {section === "default" ? (
        <PageState resource={scheme}>
          {(item) => (
            <section className="scheme-manager__surface p-5 space-y-3">
              <h2 className="font-semibold">Default fallback scheme</h2>
              <p className="scheme-manager__muted text-sm">
                The active default is used for new registrations and whenever an assigned scheme is
                inactive.
              </p>
              {item.isDefault === 1 ? (
                <span className="scheme-state scheme-state--configured">Current default</span>
              ) : (
                <button
                  className="scheme-button scheme-button--primary"
                  disabled={item.status !== 1}
                  onClick={() => setConfirmDefault(true)}
                >
                  Make Default Scheme
                </button>
              )}
              {item.status !== 1 && (
                <p className="scheme-feedback scheme-feedback--error">
                  Activate this scheme before making it the default.
                </p>
              )}
            </section>
          )}
        </PageState>
      ) : (
        <PageState
          resource={resource}
          empty={
            section === "customers"
              ? "No customers are directly assigned to this scheme."
              : `No ${titles[section].toLowerCase()} is available.`
          }
        >
          {({ items, pagination }) => (
            <>
              <section className="scheme-manager__surface scheme-table-wrap">
                <table className="scheme-table">
                  <thead>
                    <tr>
                      {section === "customers" ? (
                        <>
                          <th>Customer</th>
                          <th>Status</th>
                          <th>Effective Scheme</th>
                        </>
                      ) : section === "versions" ? (
                        <>
                          <th>Version</th>
                          <th>Status</th>
                          <th>Published</th>
                        </>
                      ) : (
                        <>
                          <th>Event</th>
                          <th>Administrator</th>
                          <th>Date</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.id}>
                        {section === "customers" ? (
                          <>
                            <td>
                              <span className="scheme-table__name">{item.name}</span>
                              <span className="scheme-manager__muted block text-xs">
                                {item.email}
                              </span>
                            </td>
                            <td>{item.status}</td>
                            <td>
                              {item.effectiveSchemeName}
                              {item.resolutionSource === "default" && (
                                <span className="block text-xs text-amber-700">
                                  Default fallback
                                </span>
                              )}
                            </td>
                          </>
                        ) : section === "versions" ? (
                          <>
                            <td>Version {item.versionNumber}</td>
                            <td>
                              <span
                                className={`scheme-state scheme-state--${item.status === "published" ? "configured" : item.status === "draft" ? "partial" : "empty"}`}
                              >
                                {item.status}
                              </span>
                            </td>
                            <td>
                              {item.publishedAt ? new Date(item.publishedAt).toLocaleString() : "—"}
                            </td>
                          </>
                        ) : (
                          <>
                            <td>{item.action.replaceAll("_", " ").toLowerCase()}</td>
                            <td>{item.administratorName}</td>
                            <td>{new Date(Number(item.createdAt) * 1000).toLocaleString()}</td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              <Pager pagination={pagination} onChange={setOffset} />
            </>
          )}
        </PageState>
      )}
      {section === "customers" && <SchemeCustomerPanel scheme={scheme?.data} />}
      {confirmDefault && (
        <ConfirmModal
          title="Replace the default scheme?"
          description="This change is atomic. New registrations and inactive-scheme fallback will immediately use this scheme."
          confirmLabel="Make Default"
          busy={busy}
          onCancel={() => setConfirmDefault(false)}
          onConfirm={makeDefault}
        />
      )}
    </div>
  );
}

export default function AdminSchemeManager() {
  const { pathname, search, state } = useLocation();
  const pricing = matchPath(
    "/admin/schemes/:schemeId/services/:uuid/operators/:operatorId/pricing",
    pathname,
  );
  const operators = matchPath("/admin/schemes/:schemeId/services/:uuid", pathname);
  const services = matchPath("/admin/schemes/:schemeId/services", pathname);
  const secondary = matchPath("/admin/schemes/:schemeId/:section", pathname);
  let page;
  if (pathname === "/admin/schemes") page = <SchemeListPage />;
  else if (matchPath("/admin/schemes/create", pathname)) {
    const params = new URLSearchParams(search);
    params.set("create", "1");
    page = <Navigate to={{ pathname: "/admin/schemes", search: `?${params}` }} replace />;
  } else if (pricing) {
    const { schemeId, uuid, operatorId } = pricing.params;
    page = (
      <Navigate
        replace
        state={state}
        to={{
          pathname: `/admin/schemes/${schemeId}/services/${uuid}`,
          search,
          hash: `#operator-${schemeQueryId(operatorId) ?? ""}`,
        }}
      />
    );
  } else if (operators) page = <SchemeServicePage key={pathname} {...operators.params} />;
  else if (services) page = <ServicesPage key={pathname} {...services.params} />;
  else if (
    secondary &&
    ["customers", "default", "versions", "audit"].includes(secondary.params.section)
  )
    page = <SecondaryPage key={pathname} {...secondary.params} />;
  else page = <Navigate to="/admin/schemes" replace />;
  return (
    <main className="scheme-manager admin-glass-workview mx-auto max-w-7xl space-y-4 pb-8">
      {page}
    </main>
  );
}
