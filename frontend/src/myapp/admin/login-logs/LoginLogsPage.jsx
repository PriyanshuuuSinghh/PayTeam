import { useEffect, useState } from "react";
import {
  Activity, Check, X, ShieldAlert, Search, ListFilter, RefreshCw, ChevronLeft,
  ChevronRight, ClipboardList, HeartPulse, ChevronDown, MapPin, Globe,
} from "lucide-react";
import { useAuth } from "../../auth/useAuth.js";
import { useReadApi } from "../../../hooks/useReadApi.js";
import RouteSkeleton from "../../../routes/RouteSkeleton";
import { analyticsToday } from "../components/analyticsDateRange";
import { readSecurityLogs, readSecurityLogHealth } from "./loginLogsApi.js";
import "../components/adminReports.css";
import "./loginLogs.css";

const metrics = [
  ["Total authentication attempts", "total", Activity, ""],
  ["Successful", "successful", Check, "success"],
  ["Failed", "failed", X, "danger"],
  ["Suspicious attempts", "suspicious", ShieldAlert, "warning"],
];
const loginColumns = ["ID & Date & Time", "Mobile", "Device / Browser", "IP Address & Location", "Status", "Message"];
const adminColumns = ["ID & Date & Time", "Admin ID", "Action", "Target", "Status", "IP Address"];
const count = value => value == null ? "—" : new Intl.NumberFormat("en-IN").format(value);
const dateFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const checkTime = new Intl.DateTimeFormat("en-IN", { timeStyle: "short", timeZone: "Asia/Kolkata" });
function displayDate(value) {
  const date = new Date(value);
  return value != null && Number.isFinite(date.getTime()) ? dateFormat.format(date) + " IST" : "—";
}

function initialFilters() {
  const to = analyticsToday();
  const from = new Date(Date.parse(to + "T00:00:00Z") - 6 * 86400000).toISOString().slice(0, 10);
  return { from, to, q: "", status: "all", event: "all", device: "all", risk: "all", userId: "", stage: "outcome", source: "all" };
}

const retentionLabels = {
  unconfigured: "Not configured",
  invalid_configuration: "Invalid configuration",
  within_window: "Within policy",
  review_required: "Review required",
  unknown: "Unknown",
};

function auditStatus({ failed, data, fetching }) {
  if (failed) return ["error", "Check failed"];
  if (!data || fetching) return ["idle", "Checking…"];
  const { storage, monitor, retention } = data;
  if (storage === "unavailable") return ["error", "Storage unavailable"];
  if (["invalid_configuration", "review_required"].includes(retention.status)) return ["warning", "Review retention"];
  if (storage !== "available") return ["warning", "Storage unknown"];
  if (monitor.failed || monitor.timedOut || monitor.saturated || monitor.metadataUnavailable) {
    return ["warning", "Issues recorded"];
  }
  return ["ok", "Storage online"];
}

function AuditHealth({ sessionKey, enabled }) {
  const [expanded, setExpanded] = useState(false);
  const health = useReadApi({
    key: ["security-log-health", sessionKey],
    load: ({ signal }) => readSecurityLogHealth(signal),
    enabled,
  });
  const snapshot = health.failed ? null : health.data;
  const { monitor, retention, storage } = snapshot ?? {};
  const [tone, status] = auditStatus(health);

  return (
    <section className="pt-panel pt-audit" aria-label="Audit health" aria-busy={health.fetching}>
      <div className="pt-audit-bar">
        <div className="pt-audit-title">
          <span className="pt-audit-icon"><HeartPulse size={20} aria-hidden="true" /></span>
          <h2>Audit health</h2>
          <span className="pt-audit-badge" data-tone={tone} role="status">{status}</span>
        </div>
        {snapshot && (
          <div className="pt-audit-summary">
            <span><b>{count(monitor.saved)}</b> saved</span>
            <span><b>{count(monitor.failed)}</b> {monitor.failed === 1 ? "write failure" : "write failures"}</span>
            <span><b>{count(monitor.queued)}</b> queued</span>
          </div>
        )}
        <div className="pt-audit-tools">
          {snapshot && <small title={displayDate(health.updatedAt)}>Checked {checkTime.format(health.updatedAt)} IST</small>}
          <button type="button" className="pt-button" onClick={() => void health.refresh()}
            disabled={health.fetching} aria-label="Refresh audit health" title="Refresh audit health">
            <RefreshCw size={15} aria-hidden="true" />{health.failed && "Retry"}
          </button>
          {snapshot && (
            <button type="button" className="pt-button" aria-expanded={expanded}
              aria-controls="audit-details" onClick={() => setExpanded(value => !value)}>
              {expanded ? "Hide details" : "Details"} <ChevronDown size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      {snapshot && (
        <div id="audit-details" className="pt-audit-details" hidden={!expanded}>
          <dl>
            <div><dt>In progress</dt><dd>{count(monitor.inFlight)}</dd></div>
            <div><dt>Timed out</dt><dd>{count(monitor.timedOut)}</dd></div>
            <div><dt>Queue full</dt><dd>{count(monitor.saturated)}</dd></div>
            <div><dt>Missing metadata</dt><dd>{count(monitor.metadataUnavailable)}</dd></div>
          </dl>
          <div className="pt-audit-notes">
            <span>Storage {storage} · Server counters since {displayDate(monitor.startedAt)}</span>
            <span>Last issue · {monitor.lastFailureAt ? displayDate(monitor.lastFailureAt) : "None recorded"}</span>
            <span>Retention · {retentionLabels[retention.status] ?? "Unknown"}
              {retention.days ? ` (${retention.days} days)` : ""} · No automatic deletion</span>
          </div>
        </div>
      )}
    </section>
  );
}

function LogAddress({ row, showLocation = false }) {
  const ip = row.ipAddress;
  const place = [row.city, row.state, row.country]
    .map(value => typeof value === "string" ? value.trim() : "")
    .filter(Boolean).join(", ");
  return (
    <td className="pt-log-address">
      {ip ? (
        <span>
          <Globe size={14} aria-hidden="true" />
          <bdi>{ip}</bdi>
        </span>
      ) : "—"}
      {showLocation && (
        <small>
          <MapPin size={13} aria-hidden="true" />
          {place || "—"}
        </small>
      )}
    </td>
  );
}

function FilterSelect({ label, value, onChange, options }) {
  return <label>{label}<select value={value} onChange={e => onChange(e.target.value)}>
    {options.map(([key, text]) => <option value={key} key={key}>{text}</option>)}
  </select></label>;
}

function LogStatus({ status }) {
  return <span className={`pt-log-status ${status === "success" ? "is-success" : "is-failed"}`}>
    {status === "success" ? "Success" : "Failed"}
  </span>;
}

function LoginRow({ row, selectCustomer }) {
  return <tr>
    <td><strong>{row.id}</strong><small>{displayDate(row.createdAt)}</small></td>
    <td>{row.userId ? <button type="button" className="pt-log-customer" onClick={() => selectCustomer(row.userId)} title="View authentication history for this account">{row.mobile || `ID: ${row.userId}`}</button> : row.mobile || "—"}</td>
    <td>{row.deviceType} / {row.browser}<small>{row.operatingSystem}</small></td>
    <LogAddress row={row} showLocation />
    <td><LogStatus status={row.status}/></td>
    <td>{row.message}{row.stage && row.stage !== "outcome" && <small>{row.stage === "otp_request" ? "OTP request" : "OTP resend"}</small>}{row.riskReason && <small className="pt-log-risk"><ShieldAlert size={13}/>{row.riskReason}</small>}</td>
  </tr>;
}

function AdminRow({ row }) {
  return <tr>
    <td><strong>{row.id}</strong><small>{displayDate(row.createdAt)}</small></td>
    <td>{row.actorId}</td>
    <td>{row.action}<small>{row.recordSource === "transaction" ? "Committed database change" : `${row.method} · HTTP outcome`}</small></td>
    <td>{row.targetRef || "—"}</td>
    <td><LogStatus status={row.status}/><small>{row.recordSource === "transaction" ? "Committed" : `HTTP ${row.httpStatus}`}</small></td>
    <LogAddress row={row} />
  </tr>;
}

export default function LoginLogsPage({ mode = "login" }) {
  const { user, sessionTag } = useAuth();
  return <LogContent key={JSON.stringify([mode, user?.id, sessionTag])} mode={mode} sessionKey={[user?.id, sessionTag]} enabled={Boolean(user?.id)}/>;
}

function LogContent({ mode, sessionKey, enabled }) {
  const admin = mode === "admin";
  const [draft, setDraft] = useState(initialFilters);
  const [applied, setApplied] = useState(draft);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [showFilters, setShowFilters] = useState(false);
  const [notice, setNotice] = useState("");
  const query = useReadApi({
    key: ["security-logs", mode, sessionKey, applied, page, pageSize],
    load: ({ signal }) => readSecurityLogs(mode, { ...applied, page, pageSize }, signal),
    enabled,
  });
  const data = query.failed ? null : query.data;
  const stats = data?.stats;
  const maxPage = Math.max(1, Math.ceil((stats?.total || 0) / pageSize));
  useEffect(() => { if (stats && page > maxPage) setPage(maxPage); }, [stats, page, maxPage]);
  const change = (key, value) => setDraft(previous => ({ ...previous, [key]: value }));

  function apply(event) {
    event.preventDefault();
    if (!draft.from || !draft.to || draft.from > draft.to || draft.to > analyticsToday() ||
        Date.parse(draft.to) - Date.parse(draft.from) > 89 * 86400000) {
      setNotice("Choose a valid date range of at most 90 days.");
      return;
    }
    setNotice("");
    setPage(1);
    if (page === 1 && JSON.stringify(draft) === JSON.stringify(applied)) void query.refresh();
    else setApplied({ ...draft, q: draft.q.trim() });
    setShowFilters(false);
  }
  function reset() {
    const next = initialFilters();
    setDraft(next);
    setApplied(next);
    setPage(1);
    setNotice("");
  }
  function selectCustomer(userId) {
    const next = { ...applied, userId, q: "" };
    setDraft(next);
    setApplied(next);
    setPage(1);
  }
  const stageLabel = { outcome: "Authentication outcomes", otp_request: "OTP requests", otp_resend: "OTP resends", all: "All authentication events" }[applied.stage];
  return <div className="pt-reports pt-security-logs">
    <header className="pt-report-title">
      <h1>{admin ? "Admin Activity Logs" : "Login Logs"}</h1>
      <p>{admin ? "Review committed changes and privileged API outcomes" : stageLabel} · IST</p>
    </header>
    <AuditHealth sessionKey={sessionKey} enabled={enabled} />
    {!admin && <section className="pt-metrics" aria-label="Filtered authentication statistics">
      {metrics.map(([label, key, Icon, tone]) => <article key={key} className={`pt-metric ${tone}`}>
        <span className="pt-metric-icon"><Icon size={22} aria-hidden="true"/></span>
        <div><h2>{key === "total" && applied.stage !== "outcome" ? "Total selected events" : label}</h2><strong>{count(stats?.[key])}</strong><p>{query.loading ? "Loading…" : "Matching records"}</p></div>
      </article>)}
    </section>}
    <section className="pt-panel pt-report-panel" aria-label={admin ? "Admin activity" : "Authentication logs"}>
      <form onSubmit={apply}>
        <div className="pt-table-surface">
          <div className="pt-toolbar">
            <label>Show<select value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}>
              {[10, 25, 50, 100].map(size => <option key={size}>{size}</option>)}
            </select></label>
            <label className="pt-search"><Search size={18} aria-hidden="true"/>
              <input aria-label="Search logs" placeholder={admin ? "Search admin, action, target, IP…" : "Search mobile, IP, city, state, country or browser…"} maxLength={100} value={draft.q} onChange={e => change("q", e.target.value)}/>
            </label>
            <div className="pt-actions">
              <button type="submit" className="pt-button pt-primary">Search</button>
              <button type="button" className="pt-button" onClick={reset}>Reset Filters</button>
              <button type="button" className="pt-button" onClick={() => void query.refresh()} disabled={query.fetching} aria-label="Refresh logs"><RefreshCw size={16}/></button>
              <button type="button" className="pt-button" onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters} aria-controls="security-log-filters"><ListFilter size={16}/> Filter</button>
            </div>
          </div>
          <div className="pt-filters" id="security-log-filters" hidden={!showFilters}>
            <label>From<input type="date" value={draft.from} max={draft.to || analyticsToday()} onChange={e => change("from", e.target.value)}/></label>
            <label>To<input type="date" value={draft.to} min={draft.from} max={analyticsToday()} onChange={e => change("to", e.target.value)}/></label>
            <FilterSelect label="Status" value={draft.status} onChange={v => change("status", v)} options={[["all", "All statuses"], ["success", "Success"], ["failed", "Failed"]]}/>
            {admin && <FilterSelect label="Record source" value={draft.source} onChange={v => change("source", v)} options={[["all", "All records"], ["transaction", "Committed changes"], ["http", "HTTP outcomes"]]}/>}
            {!admin && <>
              <FilterSelect label="Stage" value={draft.stage} onChange={v => change("stage", v)} options={[["outcome", "Authentication outcomes"], ["otp_request", "OTP requests"], ["otp_resend", "OTP resends"], ["all", "All events"]]}/>
              <FilterSelect label="Event" value={draft.event} onChange={v => change("event", v)} options={[["all", "All events"], ["login", "Login"], ["registration", "Registration"]]}/>
              <FilterSelect label="Device" value={draft.device} onChange={v => change("device", v)} options={["all", "Desktop", "Mobile", "Tablet", "Unknown"].map(v => [v, v === "all" ? "All devices" : v])}/>
              <FilterSelect label="Risk" value={draft.risk} onChange={v => change("risk", v)} options={[["all", "All risks"], ["flagged", "Flagged"], ["normal", "Not flagged"]]}/>
            </>}
            <button type="submit" className="pt-button pt-primary">Apply filters</button>
          </div>
          {applied.userId && <div className="pt-log-history">Account ID: {applied.userId} · Authentication history <button className="pt-button" type="button" onClick={() => selectCustomer("")}>Clear account filter</button></div>}
          {notice && <p role="alert" className="pt-report-notice">{notice}</p>}
          <div className="pt-table-wrap" tabIndex={0} role="region" aria-label="Security log table">
            <table className="pt-table">
              <thead><tr>{(admin ? adminColumns : loginColumns).map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
              <tbody>
                {data?.rows.map(row => admin ? <AdminRow key={row.id} row={row}/> : <LoginRow key={row.id} row={row} selectCustomer={selectCustomer}/>)}
                {!data?.rows.length && <tr><td colSpan={6}>
                  {query.loading ? <RouteSkeleton compact message="Loading security logs…"/> : <div className="pt-no-data"><ClipboardList size={32}/><strong>{query.failed ? "Logs could not be loaded" : "No matching records"}</strong><span>{query.failed ? "Retry using Refresh." : "Try a different date range or filter."}</span></div>}
                </td></tr>}
              </tbody>
            </table>
          </div>
          <footer className="pt-pagination">
            <span>{stats ? `${count(stats.total)} matching records` : "Records unavailable"}</span>
            <div>
              <button type="button" className="pt-button" disabled={query.fetching || page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={17}/></button>
              <span>Page {page} of {stats ? maxPage : "—"}</span>
              <button type="button" className="pt-button" disabled={query.fetching || !stats || page >= maxPage} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={17}/></button>
            </div>
          </footer>
        </div>
      </form>
    </section>
  </div>;
}
