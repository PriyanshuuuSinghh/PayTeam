import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import FormDialog from "../../../components/workspace/FormDialog";
import { readSchemeManager, schemeManagerError, schemeQueryId, writeSchemeManager } from "../services/schemeManagerApi";
import SchemePricingEditor from "./SchemePricingEditor";
import SchemePricingSimulator from "./SchemePricingSimulator";
import SchemeCustomerPanel from "./SchemeCustomerPanel";

const control = "admin-glass-control rounded-xl border px-3 py-2";

function useSchemeData(path, revision, keepPrevious = false) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    readSchemeManager(path, controller.signal).then((data) => setResult({ path, revision, data })).catch((error) => {
      if (!controller.signal.aborted) setResult({ path, revision, error: schemeManagerError(error) });
    });
    return () => controller.abort();
  }, [path, revision]);
  if (result?.path !== path) return null;
  if (result.revision === revision) return result;
  return keepPrevious && result.data ? { ...result, refreshing: true } : null;
}

function Results({ result, empty, retry, children }) {
  if (!result) return <p role="status">Loading…</p>;
  if (result.error) return <div className="grid gap-2">
    <p role="alert">{result.error}</p>
    {retry && <button className="gw-chip justify-self-start" type="button" onClick={retry}>Retry</button>}
  </div>;
  if (empty && !(Array.isArray(result.data) ? result.data : result.data.items).length) return <p role="status">{empty}</p>;
  return children(result.data);
}

function Pager({ pagination, onChange, label }) {
  if (!pagination || (!pagination.offset && pagination.total <= pagination.limit)) return null;
  const { offset, limit, total } = pagination;
  return <div className="flex flex-wrap gap-2">
    <button type="button" className="gw-chip" disabled={!offset} onClick={() => onChange(Math.max(0, offset - limit))}>Previous {label}</button>
    <button type="button" className="gw-chip" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>Next {label}</button>
  </div>;
}

function SchemeForm({ scheme, busy, onSave, onClose, error }) {
  return <FormDialog title={scheme ? "Edit scheme" : "Create scheme"} close={() => { if (!busy) onClose(); }}>
    <form className="admin-glass-menu admin-glass-modal grid gap-3 rounded-xl border p-6" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      onSave({ ...(scheme ? {} : { code: fields.get("code") }), name: fields.get("name"), description: fields.get("description") });
    }}>
      <h2 className="font-semibold">{scheme ? "Edit scheme" : "Create scheme"}</h2>
      {!scheme && <label className="grid gap-1">Scheme code
        <input name="code" className={control} required pattern="[A-Z][A-Z0-9_\-]{0,39}" maxLength={40} />
      </label>}
      <label className="grid gap-1">Name <input name="name" className={control} required maxLength={150} defaultValue={scheme?.name} /></label>
      <label className="grid gap-1">Description <textarea name="description" className={control} maxLength={500} defaultValue={scheme?.description} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button className="gw-chip" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="gw-chip" type="submit" disabled={busy}>{scheme ? "Save scheme" : "Create scheme"}</button>
      </div>
    </form>
  </FormDialog>;
}

function SchemeVersion({ path, revision, busy, mutate, version, refreshing, retry }) {
  const [serviceOffset, setServiceOffset] = useState(0);
  const [serviceId, setServiceId] = useState(null);
  const [operatorId, setOperatorId] = useState(null);
  const services = useSchemeData(`${path}/services?offset=${serviceOffset}`, revision);
  const service = services?.data?.items.find(({ serviceId: id }) => id === serviceId);
  const operatorsPath = serviceId && `${path}/services/${serviceId}/operators`;
  const operators = useSchemeData(operatorsPath, revision);
  const operator = operators?.data?.find(({ id }) => id === operatorId);
  const editable = !refreshing && version.status === "draft";
  return <div className="grid gap-4">
    <section className="gw-panel space-y-3">
      <h3 className="font-semibold">Version {version.versionNumber} · {version.status}</h3>
      <h3 className="font-semibold">Services</h3>
      <Results result={services} retry={retry} empty="No catalogue services are linked to this version.">{({ items, pagination }) => <>
        <ul className="grid gap-2">
          {items.map((item) => <li key={item.serviceId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
            <button type="button" className="gw-chip" disabled={busy} aria-pressed={serviceId === item.serviceId} onClick={() => {
              setServiceId(item.serviceId); setOperatorId(null);
            }}>{item.name}</button>
            <span className="text-sm">{item.catalogueStatus !== 1 ? "Catalogue inactive" : item.status === 1 ? "Enabled in version" : "Disabled in version"}</span>
            {editable && item.catalogueStatus === 1 && <button type="button" className="gw-chip" disabled={busy}
              onClick={() => mutate("PUT", `${path}/services/${item.serviceId}`, { status: item.status === 1 ? 0 : 1 }, "Service configuration saved.")}>
              {item.status === 1 ? "Disable service" : "Enable service"}
            </button>}
          </li>)}
        </ul>
        <Pager pagination={pagination} label="services" onChange={(offset) => {
          setServiceOffset(offset); setServiceId(null); setOperatorId(null);
        }} />
      </>}</Results>
    </section>
    {serviceId && <section className="gw-panel space-y-3">
      <h3 className="font-semibold">{service?.name ?? "Service"} operators</h3>
      <Results result={operators} retry={retry} empty="No operator mappings for this service.">{(items) => <ul className="grid gap-2">
        {items.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
          <button type="button" className="gw-chip" disabled={busy} aria-pressed={operatorId === item.id}
            onClick={() => setOperatorId(item.id)}>{item.name}</button>
          <span className="text-sm">{!item.approved ? "Inactive mapping" : item.pricing ? "Configured" : "Pricing missing"}</span>
        </li>)}
      </ul>}</Results>
    </section>}
    {operator && <SchemePricingEditor key={`${revision}:${serviceId}:${operatorId}`} operator={operator}
      editable={editable && operator.approved} busy={busy} onSave={(body) =>
        mutate("PUT", `${operatorsPath}/${operatorId}/pricing`, body, "Pricing saved.")} />}
    {operator?.approved && <SchemePricingSimulator key={`${serviceId}:${operatorId}`} serviceId={serviceId} operatorId={operatorId} />}
  </div>;
}

function SchemeDetails({ schemeId, revision, busy, mutate, versionId, setVersionId, openEdit, retry }) {
  const [versionOffset, setVersionOffset] = useState(0);
  const [publishVersionId, setPublishVersionId] = useState(null);
  const [confirmLifecycle, setConfirmLifecycle] = useState(null);
  const path = `/${schemeId}`;
  const scheme = useSchemeData(path, revision);
  const versions = useSchemeData(`${path}/versions?offset=${versionOffset}`, revision);
  const versionPath = versionId && `${path}/versions/${versionId}`;
  const version = useSchemeData(versionPath, revision, true);
  const selectedVersion = version?.refreshing ? null : version?.data;
  const confirmPublish = publishVersionId === versionId;

  function selectNew(item) {
    setVersionOffset(0);
    setVersionId(item.id);
  }

  return <div className="grid gap-4">
    <section className="gw-panel space-y-3">
      <Results result={scheme} retry={retry}>{(item) => <>
        <div>
          <h2 className="text-lg font-semibold">{item.name}</h2>
          <p>{item.code} · {item.status === 1 ? "Active" : "Inactive"}{item.isDefault === 1 ? " · Default" : ""}</p>
          {item.description && <p className="mt-1 text-sm">{item.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="gw-chip" type="button" disabled={busy} onClick={() => openEdit(item)}>Edit scheme</button>
          <button className="gw-chip" type="button" disabled={busy || item.isDefault === 1}
            onClick={() => item.status === 1 ? setConfirmLifecycle("deactivate") :
              mutate("POST", `${path}/activate`, undefined, "Scheme status updated.")}>
            {item.status === 1 ? "Deactivate" : "Activate"}
          </button>
          <button className="gw-chip" type="button" disabled={busy || item.isDefault === 1 || item.status !== 1}
            onClick={() => setConfirmLifecycle("default")}>Make default</button>
        </div>
        {confirmLifecycle && <div className="grid gap-2">
          <p>{confirmLifecycle === "default" ? "This scheme will be used for new customers and default fallback." :
            "Customers will keep this assignment and use the default scheme until reactivation."}</p>
          <div className="flex flex-wrap gap-2">
            <button className="gw-chip" type="button" disabled={busy} onClick={() =>
              mutate(confirmLifecycle === "default" ? "PUT" : "POST", `${path}/${confirmLifecycle}`, undefined,
                confirmLifecycle === "default" ? "Default scheme updated." : "Scheme status updated.", () => setConfirmLifecycle(null))}>
              {confirmLifecycle === "default" ? "Confirm default" : "Confirm deactivation"}
            </button>
            <button className="gw-chip" type="button" disabled={busy} onClick={() => setConfirmLifecycle(null)}>Cancel</button>
          </div>
        </div>}
      </>}</Results>
    </section>
    <SchemeCustomerPanel scheme={scheme?.data} revision={revision} versionId={versionId} />
    <section className="gw-panel space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Versions</h3>
        <button className="gw-chip" type="button" disabled={busy || !scheme?.data}
          onClick={() => mutate("POST", `${path}/versions`, undefined, "Draft created.", selectNew)}>New draft</button>
      </div>
      <Results result={versions} retry={retry} empty="This scheme has no versions.">{({ items, pagination }) => <>
        <div className="flex flex-wrap gap-2">
          {items.map((item) => <button type="button" key={item.id} className="gw-chip" disabled={busy} aria-pressed={versionId === item.id}
            onClick={() => { setVersionId(item.id); setPublishVersionId(null); }}>Version {item.versionNumber} · {item.status}</button>)}
        </div>
        <Pager pagination={pagination} label="versions" onChange={(offset) => {
          setVersionOffset(offset); setVersionId(null); setPublishVersionId(null);
        }} />
      </>}</Results>
      {selectedVersion && <div className="flex flex-wrap gap-2">
        <button className="gw-chip" type="button" disabled={busy} onClick={() =>
          mutate("POST", versionPath + "/clone", undefined, "Version cloned to a draft.", selectNew)}>Clone as draft</button>
        {selectedVersion.status === "draft" && !confirmPublish && <button className="gw-chip" type="button" disabled={busy}
          onClick={() => setPublishVersionId(versionId)}>Publish version</button>}
        {selectedVersion.status === "draft" && confirmPublish && <div className="grid gap-2">
          <p>Publishing locks this version and retires the previous published version.</p>
          <div className="flex flex-wrap gap-2">
            <button className="gw-chip" type="button" disabled={busy} onClick={() =>
              mutate("POST", versionPath + "/publish", undefined, "Version published.", () => setPublishVersionId(null))}>Confirm publish</button>
            <button className="gw-chip" type="button" disabled={busy} onClick={() => setPublishVersionId(null)}>Cancel</button>
          </div>
        </div>}
      </div>}
    </section>
    {versionPath && <Results result={version} retry={retry}>{(item) => <SchemeVersion key={versionPath} path={versionPath}
      revision={revision} busy={busy || version.refreshing} mutate={mutate} version={item}
      refreshing={version.refreshing} retry={retry} />}</Results>}
  </div>;
}

export default function AdminSchemeManager() {
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [params, setParams] = useSearchParams();
  const schemeId = schemeQueryId(params.get("scheme"));
  const versionId = schemeId ? schemeQueryId(params.get("version")) : null;
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const schemes = useSchemeData(schemeId ? null : `?offset=${offset}`, revision);

  async function mutate(method, path, body, message, onSuccess) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await writeSchemeManager(method, path, body);
      onSuccess?.(result);
      setRevision((value) => value + 1);
      setNotice({ message });
    } catch (error) {
      setNotice({ message: schemeManagerError(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  function selectScheme(id, version = null) {
    const next = new URLSearchParams();
    if (id) next.set("scheme", id);
    if (id && version) next.set("version", version);
    setParams(next);
    setNotice(null);
  }

  function selectVersion(id) {
    const next = new URLSearchParams(params);
    if (id) next.set("version", id);
    else next.delete("version");
    setNotice(null);
    setParams(next);
  }

  const retry = () => setRevision((value) => value + 1);

  return <div className="admin-glass-workview mx-auto max-w-7xl space-y-4 pb-8">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-xl font-semibold">Scheme Manager</h1><p className="text-sm">Manage versioned charge and cashback configurations.</p></div>
      {schemeId ? <button type="button" className="gw-chip" disabled={busy} onClick={() => selectScheme(null)}>Back to schemes</button> :
        <button type="button" className="gw-chip" disabled={!schemes?.data || busy} onClick={() => { setNotice(null); setForm({}); }}>Create scheme</button>}
    </div>
    {notice && !form && <p className="gw-panel" role={notice.error ? "alert" : "status"}>{notice.message}</p>}
    {schemeId ? <SchemeDetails key={schemeId} schemeId={schemeId} revision={revision} busy={busy} mutate={mutate}
      versionId={versionId} setVersionId={selectVersion} retry={retry} openEdit={(item) => { setNotice(null); setForm({ scheme: item }); }} /> :
      <section className="gw-panel space-y-3">
        <h2 className="font-semibold">Schemes</h2>
        <Results result={schemes} retry={retry} empty="No schemes found.">{({ items, pagination }) => <>
          <ul className="grid gap-2">
            {items.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
              <button type="button" className="gw-chip" onClick={() => selectScheme(item.id)}>{item.name}</button>
              <span className="text-sm">{item.code} · {item.status === 1 ? "Active" : "Inactive"}{item.isDefault === 1 ? " · Default" : ""}</span>
            </li>)}
          </ul>
          <Pager pagination={pagination} label="schemes" onChange={setOffset} />
        </>}</Results>
      </section>}
    {form && <SchemeForm scheme={form.scheme} busy={busy} error={notice?.error ? notice.message : null}
      onClose={() => { setForm(null); setNotice(null); }} onSave={(body) => {
        if (form.scheme) mutate("PATCH", `/${form.scheme.id}`, body, "Scheme updated.", () => setForm(null));
        else mutate("POST", "", body, "Scheme created.", (item) => {
          setForm(null); selectScheme(item.id, item.initialVersion.id);
        });
      }} />}
  </div>;
}
