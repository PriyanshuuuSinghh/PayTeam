import { useEffect, useState } from "react";
import FormDialog from "../../../components/workspace/FormDialog";
import { readSchemeManager, schemeManagerError, writeSchemeManager } from "../services/schemeManagerApi";
import SchemePricingEditor from "./SchemePricingEditor";
import SchemePricingSimulator from "./SchemePricingSimulator";

const control = "admin-glass-control rounded-xl border px-3 py-2";

function useSchemeData(path, revision) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    readSchemeManager(path, controller.signal).then((data) => setResult({ path, revision, data })).catch((error) => {
      if (!controller.signal.aborted) setResult({ path, revision, error: schemeManagerError(error) });
    });
    return () => controller.abort();
  }, [path, revision]);
  return result?.path === path && result.revision === revision ? result : null;
}

function Results({ result, empty, children }) {
  if (!result) return <p role="status">Loading…</p>;
  if (result.error) return <p role="alert">{result.error}</p>;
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

function SchemeVersion({ path, revision, busy, mutate, versionId }) {
  const [serviceOffset, setServiceOffset] = useState(0);
  const [serviceId, setServiceId] = useState(null);
  const [operatorId, setOperatorId] = useState(null);
  const version = useSchemeData(path, revision);
  const services = useSchemeData(`${path}/services?offset=${serviceOffset}`, revision);
  const service = services?.data?.items.find(({ serviceId: id }) => id === serviceId);
  const operatorsPath = serviceId && `${path}/services/${serviceId}/operators`;
  const operators = useSchemeData(operatorsPath, revision);
  const operator = operators?.data?.find(({ id }) => id === operatorId);
  const editable = version?.data?.status === "draft";
  return <div className="grid gap-4">
    <section className="gw-panel space-y-3">
      <Results result={version}>{(item) => <h3 className="font-semibold">Version {item.versionNumber} · {item.status}</h3>}</Results>
      <h3 className="font-semibold">Services</h3>
      <Results result={services} empty="No catalogue services are linked to this version.">{({ items, pagination }) => <>
        <ul className="grid gap-2">
          {items.map((item) => <li key={item.serviceId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
            <button type="button" className="gw-chip" aria-pressed={serviceId === item.serviceId} onClick={() => {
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
      <Results result={operators} empty="No operator mappings for this service.">{(items) => <ul className="grid gap-2">
        {items.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
          <button type="button" className="gw-chip" aria-pressed={operatorId === item.id}
            onClick={() => setOperatorId(item.id)}>{item.name}</button>
          <span className="text-sm">{!item.approved ? "Inactive mapping" : item.pricing ? "Configured" : "Pricing missing"}</span>
        </li>)}
      </ul>}</Results>
    </section>}
    {operator && <SchemePricingEditor key={`${versionId}:${serviceId}:${operatorId}`} operator={operator}
      editable={editable && operator.approved} busy={busy} onSave={(body) =>
        mutate("PUT", `${operatorsPath}/${operatorId}/pricing`, body, "Pricing saved.")} />}
    {operator?.approved && <SchemePricingSimulator key={`${serviceId}:${operatorId}`} serviceId={serviceId} operatorId={operatorId} />}
  </div>;
}

function SchemeDetails({ schemeId, revision, busy, mutate, versionId, setVersionId, openEdit }) {
  const [versionOffset, setVersionOffset] = useState(0);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const path = `/${schemeId}`;
  const scheme = useSchemeData(path, revision);
  const versions = useSchemeData(`${path}/versions?offset=${versionOffset}`, revision);
  const selectedVersion = versions?.data?.items.find(({ id }) => id === versionId);
  const versionPath = versionId && `${path}/versions/${versionId}`;

  function selectNew(item) {
    setVersionOffset(0);
    setVersionId(item.id);
  }

  return <div className="grid gap-4">
    <section className="gw-panel space-y-3">
      <Results result={scheme}>{(item) => <>
        <div>
          <h2 className="text-lg font-semibold">{item.name}</h2>
          <p>{item.code} · {item.status === 1 ? "Active" : "Inactive"}{item.isDefault === 1 ? " · Default" : ""}</p>
          {item.description && <p className="mt-1 text-sm">{item.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="gw-chip" type="button" disabled={busy} onClick={() => openEdit(item)}>Edit scheme</button>
          <button className="gw-chip" type="button" disabled={busy || item.isDefault === 1}
            onClick={() => mutate("POST", `${path}/${item.status === 1 ? "deactivate" : "activate"}`, undefined, "Scheme status updated.")}>
            {item.status === 1 ? "Deactivate" : "Activate"}
          </button>
          <button className="gw-chip" type="button" disabled={busy || item.isDefault === 1 || item.status !== 1}
            onClick={() => mutate("PUT", `${path}/default`, undefined, "Default scheme updated.")}>Make default</button>
        </div>
      </>}</Results>
    </section>
    <section className="gw-panel space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Versions</h3>
        <button className="gw-chip" type="button" disabled={busy || !scheme?.data}
          onClick={() => mutate("POST", `${path}/versions`, undefined, "Draft created.", selectNew)}>New draft</button>
      </div>
      <Results result={versions} empty="This scheme has no versions.">{({ items, pagination }) => <>
        <div className="flex flex-wrap gap-2">
          {items.map((item) => <button type="button" key={item.id} className="gw-chip" aria-pressed={versionId === item.id}
            onClick={() => { setVersionId(item.id); setConfirmPublish(false); }}>Version {item.versionNumber} · {item.status}</button>)}
        </div>
        <Pager pagination={pagination} label="versions" onChange={(offset) => {
          setVersionOffset(offset); setVersionId(null); setConfirmPublish(false);
        }} />
      </>}</Results>
      {selectedVersion && <div className="flex flex-wrap gap-2">
        <button className="gw-chip" type="button" disabled={busy} onClick={() =>
          mutate("POST", versionPath + "/clone", undefined, "Version cloned to a draft.", selectNew)}>Clone as draft</button>
        {selectedVersion.status === "draft" && !confirmPublish && <button className="gw-chip" type="button" disabled={busy}
          onClick={() => setConfirmPublish(true)}>Publish version</button>}
        {selectedVersion.status === "draft" && confirmPublish && <div className="grid gap-2">
          <p>Publishing locks this version and retires the previous published version.</p>
          <div className="flex flex-wrap gap-2">
            <button className="gw-chip" type="button" disabled={busy} onClick={() =>
              mutate("POST", versionPath + "/publish", undefined, "Version published.", () => setConfirmPublish(false))}>Confirm publish</button>
            <button className="gw-chip" type="button" disabled={busy} onClick={() => setConfirmPublish(false)}>Cancel</button>
          </div>
        </div>}
      </div>}
    </section>
    {versionPath && <SchemeVersion key={versionPath} path={versionPath} revision={revision} busy={busy} mutate={mutate} versionId={versionId} />}
  </div>;
}

export default function AdminSchemeManager() {
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [schemeId, setSchemeId] = useState(null);
  const [versionId, setVersionId] = useState(null);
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
    setSchemeId(id);
    setVersionId(version);
    setNotice(null);
  }

  return <div className="admin-glass-workview mx-auto max-w-7xl space-y-4 pb-8">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-xl font-semibold">Scheme Manager</h1><p className="text-sm">Manage versioned charge and cashback configurations.</p></div>
      {schemeId ? <button type="button" className="gw-chip" disabled={busy} onClick={() => selectScheme(null)}>Back to schemes</button> :
        <button type="button" className="gw-chip" disabled={!schemes?.data || busy} onClick={() => { setNotice(null); setForm({}); }}>Create scheme</button>}
    </div>
    {notice && !form && <p className="gw-panel" role={notice.error ? "alert" : "status"}>{notice.message}</p>}
    {schemeId ? <SchemeDetails key={schemeId} schemeId={schemeId} revision={revision} busy={busy} mutate={mutate}
      versionId={versionId} setVersionId={setVersionId} openEdit={(item) => { setNotice(null); setForm({ scheme: item }); }} /> :
      <section className="gw-panel space-y-3">
        <h2 className="font-semibold">Schemes</h2>
        <Results result={schemes} empty="No schemes found.">{({ items, pagination }) => <>
          <ul className="grid gap-2">
            {items.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2">
              <button type="button" className="gw-chip" onClick={() => selectScheme(item.id)}>{item.name}</button>
              <span className="text-sm">{item.code} · {item.status === 1 ? "Active" : "Inactive"}{item.isDefault === 1 ? " · Default" : ""}</span>
            </li>)}
          </ul>
          <Pager pagination={pagination} label="schemes" onChange={setOffset} />
        </>}</Results>
        {schemes?.error && <button type="button" className="gw-chip" onClick={() => setRevision((value) => value + 1)}>Retry</button>}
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
