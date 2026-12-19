import { useEffect, useId, useRef, useState } from "react";
import RouteSkeleton from "../../../routes/RouteSkeleton";
import api from "../../../api/axios";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { useAuth } from "../../auth/useAuth.js";
import { invoiceMoney } from "../../services/add-money/payinInvoice.js";
import { reportDate, reportStatus, transactionDetail, walletDisplay, reportCsv } from "../../reports/reportFormatting.js";
import {
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  FileText,
  ListFilter,
  RefreshCw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { analyticsToday } from "./analyticsDateRange";
import "./adminReports.css";

const reportTypes = [
  { label: "All Reports", key: "all" },
  { label: "PG Reports", key: "pg" },
  { label: "Payout Reports", key: "payout" },
  { label: "BBPS Reports", key: "bbps" },
  { label: "Offline Credit Card Report", key: "offline" },
];
const metrics = [
  { label: "Total Transactions", icon: Wallet, tone: "hero" },
  { label: "Successful", icon: Check, tone: "success" },
  { label: "Pending", icon: Clock3, tone: "warning" },
  { label: "Failed", icon: X, tone: "danger" },
];
const chartRanges = ["Last 7 Days", "Today", "Yesterday", "Last 30 Days", "This Month"];
const unavailable = "This service has no confirmed reporting integration yet.";
const formatCount = value => value == null ? "—" : new Intl.NumberFormat("en-IN").format(value);
const errorText = error => error?.response?.data?.message || "Reports could not be loaded. Please try again.";

async function readReport(report, params, signal) {
  const response = await api.get("/admin/reports/" + report, { params, signal });
  const data = response.data?.data;
  if (!data || typeof data.available !== "boolean") throw new Error("Invalid report response");
  if (data.available && params.trend === "1") {
    if (!Array.isArray(data.daily) || !data.daily.every(point =>
      typeof point.date === "string" &&
      ["total", "successful", "pending", "failed"].every(key =>
        Number.isSafeInteger(point[key]) && point[key] >= 0
      ) && point.total === point.successful + point.pending + point.failed
    )) throw new Error("Invalid trend response");
  } else if (!Array.isArray(data.rows) || (data.available &&
    !["total", "successful", "pending", "failed"].every(key =>
      Number.isSafeInteger(data.stats?.[key]) && data.stats[key] >= 0))) {
    throw new Error("Invalid report response");
  }
  return data;
}

function trendDates(range) {
  const today = analyticsToday();
  const shift = days => new Date(Date.parse(today + "T00:00:00Z") - days * 86400000).toISOString().slice(0, 10);
  if (range === "Today") return { from: today, to: today };
  if (range === "Yesterday") return { from: shift(1), to: shift(1) };
  if (range === "This Month") return { from: today.slice(0, 7) + "-01", to: today };
  return { from: shift(range === "Last 30 Days" ? 29 : 6), to: today };
}
const columns = [
  "Date & Time",
  "Customer",
  "Service",
  "Transaction Details",
  "Reference Details",
  "Amount",
  "Status",
];

function initialFilters() {
  const to = analyticsToday();
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
  return { from, to, search: "", kind: "all", status: "all", method: "all" };
}

function Metric({ label, icon: Icon, tone, value, loading }) {
  return (
    <article className={`pt-metric ${tone || ""}`}>
      <span className="pt-metric-icon">
        <Icon size={22} aria-hidden="true" />
      </span>
      <div>
        <h2>{label}</h2>
        <strong>{formatCount(value)}</strong>
        <p>{loading ? "Loading…" : value == null ? "Data unavailable" : "Matching transactions"}</p>
      </div>
    </article>
  );
}

const trendSeries = [
  { key: "total", label: "Total Transactions", color: "#2576ee" },
  { key: "successful", label: "Successful", color: "#0b9d83" },
  { key: "pending", label: "Pending", color: "#d99413" },
  { key: "failed", label: "Failed", color: "#e34d69" },
];

function FrostedTrendChart({ points }) {
  const id = useId();
  const [selected, setSelected] = useState(null);
  const width = 1000, left = 60, right = 970, top = 16, bottom = 202;
  const step = Math.max(1, Math.ceil(Math.max(...points.map(p => p.total), 1) / 4));
  const max = step * 4;
  const x = i => points.length === 1 ? (left + right) / 2 : left + (right - left) * i / (points.length - 1);
  const y = value => bottom - (bottom - top) * value / max;
  const path = key => points.map((p, i) => (i ? "L" : "M") + x(i) + " " + y(p[key])).join(" ");
  const active = selected == null ? null : points[selected];
  const label = date => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(date + "T00:00:00Z"));
  return (
    <div className="pt-frosted-chart">
      {points.every(p => p.total === 0) && <p className="pt-trend-zero">No transactions in this period.</p>}
      <div className="pt-trend-canvas">
        <svg viewBox={`0 0 ${width} 232`} role="img" aria-label="Daily transaction counts by status">
          <defs>
            {trendSeries.slice(0, 2).map(series => (
              <linearGradient key={series.key} id={id + series.key} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={series.color} stopOpacity=".28" />
                <stop offset="100%" stopColor={series.color} stopOpacity=".02" />
              </linearGradient>
            ))}
          </defs>
          {Array.from({ length: 5 }, (_, i) => (
            <g key={i}>
              <line x1={left} x2={right} y1={y(i * step)} y2={y(i * step)} className="pt-trend-gridline" />
              <text x={left - 10} y={y(i * step) + 4} textAnchor="end">{formatCount(i * step)}</text>
            </g>
          ))}
          {points.length > 1 && trendSeries.slice(0, 2).map(series => (
            <path key={series.key} d={path(series.key) + ` L${x(points.length - 1)} ${bottom} L${x(0)} ${bottom} Z`} fill={`url(#${id + series.key})`} />
          ))}
          {active && <line x1={x(selected)} x2={x(selected)} y1={top} y2={bottom} className="pt-trend-guide" />}
          {trendSeries.map(series => (
            <g key={series.key}>
              <path d={path(series.key)} fill="none" stroke={series.color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              {points.map((p, i) => <circle key={p.date} cx={x(i)} cy={y(p[series.key])} r={selected === i ? 5 : 3} fill="var(--payteam-surface)" stroke={series.color} strokeWidth="2" />)}
            </g>
          ))}
          {points.map((p, i) => (i === 0 || i === points.length - 1 || i % Math.ceil(points.length / 8) === 0) && (
            <text key={p.date} x={x(i)} y={bottom + 20} textAnchor="middle">{label(p.date)}</text>
          ))}
        </svg>
        <div className="pt-trend-targets" onMouseLeave={() => setSelected(null)}>
          {points.map((p, i) => (
            <button key={p.date} type="button" style={{ left: x(i) / width * 100 + "%" }}
              aria-label={label(p.date) + ": " + trendSeries.map(s => s.label + " " + p[s.key]).join(", ")}
              onMouseEnter={() => setSelected(i)} onFocus={() => setSelected(i)}
              onBlur={() => setSelected(null)} onClick={() => setSelected(i)} />
          ))}
        </div>
        {active && (
          <div className="pt-trend-tooltip" style={{ left: Math.min(76, Math.max(2, x(selected) / width * 100 - 10)) + "%" }} role="status">
            <strong>{label(active.date)}</strong>
            {trendSeries.map(s => <span key={s.key}><i style={{ background: s.color }} />{s.label}<b>{formatCount(active[s.key])}</b></span>)}
          </div>
        )}
      </div>
      <div className="pt-trend-legend">
        {trendSeries.map(s => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}
      </div>
    </div>
  );
}

function TransactionTrend({ report, sessionKey, enabled }) {
  const [range, setRange] = useState(chartRanges[0]);
  const dates = trendDates(range);
  const query = useReadApi({
    key: ["admin-report-trend", sessionKey, report, dates],
    load: ({ signal }) => readReport(report, { ...dates, trend: "1" }, signal),
    enabled,
  });
  const points = query.failed ? [] : query.data?.daily ?? [];
  return (
    <section className="pt-panel pt-trend" aria-label="Transaction trend">
      <header className="pt-panel-heading">
        <div>
          <h2>Transaction Trend</h2>
          <p>Transaction counts by current status · {range} (IST)</p>
        </div>
        <select
          aria-label="Transaction trend period"
          value={range}
          onChange={(event) => setRange(event.target.value)}
        >
          {chartRanges.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </header>
      {points.length ? (
        <FrostedTrendChart key={report + range} points={points} />
      ) : query.loading ? (
        <RouteSkeleton compact message="Loading trend…" />
      ) : (
        <div className="pt-chart-empty">
          <BarChart3 size={26} aria-hidden="true" />
          <strong>{query.failed ? errorText(query.error) : "Trend data unavailable"}</strong>
          {query.failed && <button className="pt-button" onClick={() => void query.refresh()}>Retry</button>}
        </div>
      )}
    </section>
  );
}

function TransactionReport({ includeWallet, draft, setDraft, query, page, setPage, pageSize, setPageSize, apply, reset, exportReport, exporting, notice }) {
  const [showFilters, setShowFilters] = useState(false);
  const [bbpsAction, setBbpsAction] = useState(null);
  const [bbpsNotice, setBbpsNotice] = useState("");
  const bbpsRequest = useRef(null);
  useEffect(() => () => bbpsRequest.current?.abort(), []);
  async function resolveBbps(row, action) {
    if (bbpsRequest.current || row.kind !== "bbps") return;
    if (action === "refund" && (row.rawStatus !== "FAILED" ||
      !/^\d+\.\d{2}$/.test(row.customerPayable ?? "") ||
      !window.confirm("Refund " + invoiceMoney(row.customerPayable) + " to the customer's main wallet (full original BBPS debit including scheme charge)?"))) return;
    const controller = new AbortController();
    bbpsRequest.current = controller;
    setBbpsAction(row.requestId);
    setBbpsNotice("");
    try {
      const { data } = await api.post("/admin/reports/bbps/" + encodeURIComponent(row.requestId) + "/" + action,
        {}, { signal: controller.signal, timeout: 70000 });
      if (controller.signal.aborted) return;
      const receipt = data?.data;
      if (receipt?.orderId !== row.requestId) throw new Error("Order mismatch");
      setBbpsNotice(receipt.status === "REFUNDED" ? "Full original debit refunded."
        : receipt.status === "FAILED" ? "Verified failure. Full refund is available."
        : receipt.status === "SUCCESS" ? "Payment confirmed."
        : "Payment remains pending. Do not issue another payment or refund.");
      await query.refresh();
    } catch {
      if (!controller.signal.aborted)
        setBbpsNotice("Could not complete the action. Refresh the report before trying again.");
    } finally {
      if (bbpsRequest.current === controller) {
        bbpsRequest.current = null;
        if (!controller.signal.aborted) setBbpsAction(null);
      }
    }
  }
  const data = query.failed ? null : query.data;
  const stats = data?.available ? data.stats : null;
  const rows = data?.available ? data.rows : [];
  const maxPage = Math.max(1, Math.ceil((stats?.total ?? 0) / pageSize));
  const change = (key, value) => setDraft((previous) => ({ ...previous, [key]: value }));
  const tableColumns = includeWallet ? [...columns, "Wallet"] : columns;
  const today = analyticsToday();
  return (
    <section className="pt-panel pt-report-panel" aria-label="Transaction report">
      <form onSubmit={(event) => { apply(event); setShowFilters(false); }}>
        <div className="pt-panel-heading">
          <div className="pt-title-group">
            <span className="pt-heading-icon">
              <FileText size={22} aria-hidden="true" />
            </span>
            <div>
              <h2>Transaction Report</h2>
              <p>View customer transaction records · IST</p>
            </div>
          </div>
          <div className="pt-dates">
            <label>
              From
              <input
                type="date"
                required
                value={draft.from}
                max={draft.to || today}
                onChange={(event) => change("from", event.target.value)}
              />
            </label>
            <label>
              To
              <input
                type="date"
                required
                value={draft.to}
                min={draft.from || undefined}
                max={today}
                onChange={(event) => change("to", event.target.value)}
              />
            </label>
            <button className="pt-button pt-primary" type="submit" disabled={query.fetching}>
              <RefreshCw size={16} aria-hidden="true" /> Fetch
            </button>
          </div>
        </div>
        <div className="pt-table-surface">
          <div className="pt-toolbar">
            <label className="pt-search">
              <Search size={18} aria-hidden="true" />
              <input
                aria-label="Search transactions"
                placeholder="Search by Txn ID, customer or reference…"
                value={draft.search}
                maxLength={120}
                onChange={(event) => change("search", event.target.value)}
              />
            </label>
            <div className="pt-actions">
              <span className="pt-total" title="Filtered transaction value">
                {stats ? invoiceMoney(stats.value) : "₹ —"}<small>Filtered value</small>
              </span>
              <button className="pt-button" type="button" disabled={!stats?.total || query.fetching || exporting} onClick={exportReport}>
                <Download size={16} aria-hidden="true" /> Export
              </button>
              <button className="pt-button" type="button" disabled={query.fetching} onClick={() => void query.refresh()}>
                <RefreshCw size={16} aria-hidden="true" /> Refresh
              </button>
              <button
                className="pt-button"
                type="button"
                aria-expanded={showFilters}
                aria-controls="pt-admin-report-filters"
                onClick={() => setShowFilters((value) => !value)}
              >
                <ListFilter size={16} aria-hidden="true" /> Filters
              </button>
            </div>
          </div>
          <div id="pt-admin-report-filters" className="pt-filters" hidden={!showFilters}>
            {includeWallet && (
              <label>
                Service
                <select value={draft.kind} onChange={(event) => change("kind", event.target.value)}>
                  <option value="all">All services</option>
                  {reportTypes.slice(1).map(({ label, key }) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Transaction status
              <select
                value={draft.status}
                onChange={(event) => change("status", event.target.value)}
              >
                <option value="all">All statuses</option>
                <option value="SUCCESS">Successful</option>
                <option value="PENDING">Pending</option>
                <option value="FAILED">Failed</option>
              </select>
            </label>
            <label>
              Payment method
              <select
                value={draft.method}
                onChange={(event) => change("method", event.target.value)}
              >
                <option value="all">All methods</option>
                <option>UPI</option>
                <option>Bank Transfer</option>
                <option>Main Wallet</option>
                <option disabled>Credit Card (Offline)</option>
              </select>
            </label>
            <button className="pt-button pt-primary" type="submit" disabled={query.fetching}>
              Apply filters
            </button>
            <button className="pt-button" type="button" onClick={reset}>
              Reset filters
            </button>
          </div>
          {notice && <p role="status" className="pt-report-notice">{notice}</p>}
          {bbpsNotice && <p role="status" className="pt-report-notice">{bbpsNotice}</p>}
          <div className="pt-table-wrap" tabIndex={0} role="region" aria-label="Transaction table">
            <table className="pt-table">
              <thead>
                <tr>
                  {tableColumns.map((label) => (
                    <th scope="col" key={label}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const [date, time] = reportDate(row.createdAt);
                  const wallet = walletDisplay(row.walletDelta);
                  return (
                    <tr key={row.kind + "-" + row.id}>
                      <td><strong>{date}</strong><small>{time} IST</small></td>
                      <td><strong>{row.customerName || "—"}</strong><small>ID: {row.customerId}</small></td>
                      <td>{row.service}</td>
                      <td>{transactionDetail(row)}<small>{row.paymentMethod || "—"}</small></td>
                      <td><strong>TXN: {row.requestId}</strong><small>Provider: {row.providerReference || "—"}</small>{row.bankReference && <small>UTR: {row.bankReference}</small>}</td>
                      <td>{invoiceMoney(row.amount)}{row.kind === "bbps" && row.customerPayable != null &&
                        <small>Original debit: {invoiceMoney(row.customerPayable)}</small>}</td>
                      <td data-tone={row.status === "SUCCESS" ? "success" : row.status === "FAILED" ? "danger" : "warning"}>
                        {reportStatus(row)}
                        {row.kind === "bbps" && ["PENDING", "FAILED"].includes(row.rawStatus) && (
                          <button type="button" className="pt-button" disabled={Boolean(bbpsAction) || (row.rawStatus === "FAILED" && !row.customerPayable)}
                            onClick={() => void resolveBbps(row, row.rawStatus === "FAILED" ? "refund" : "status")}>
                            {bbpsAction === row.requestId ? "Processing…" : row.rawStatus === "FAILED" ? "Refund full debit" : "Check status"}
                          </button>
                        )}
                      </td>
                      {includeWallet && <td data-tone={wallet.tone}>{wallet.text}</td>}
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr>
                    <td colSpan={tableColumns.length}>
                      {query.loading ? (
                        <RouteSkeleton compact message="Loading transactions…" />
                      ) : (
                        <div className="pt-no-data">
                          <FileText size={32} aria-hidden="true" />
                          <strong>{query.failed ? "Report unavailable" : data?.available === false ? "Reporting data unavailable" : "No matching transactions"}</strong>
                          <span>{query.failed ? errorText(query.error) : data?.available === false ? unavailable : "Try another date range or filter."}</span>
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <footer className="pt-pagination">
            <span>{stats ? formatCount(stats.total) + " matching records" : "Records unavailable"}</span>
            <div>
              <label>
                Rows per page
                <select
                  value={pageSize}
                  onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }}
                >
                  {[10, 25, 50, 100].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <button className="pt-button" type="button" disabled={query.fetching || page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">
                <ChevronLeft size={17} />
              </button>
              <span>Page {page} of {stats ? maxPage : "—"}</span>
              <button className="pt-button" type="button" disabled={query.fetching || !stats || page >= maxPage} onClick={() => setPage(page + 1)} aria-label="Next page">
                <ChevronRight size={17} />
              </button>
            </div>
          </footer>
        </div>
      </form>
    </section>
  );
}

export default function AdminReportsPage({ report = "all" }) {
  const { user, sessionTag } = useAuth();
  return <AdminReportContent key={JSON.stringify([report, sessionTag, user?.id])} report={report} sessionKey={[sessionTag, user?.id]} enabled={Boolean(user?.id)} />;
}

function AdminReportContent({ report, sessionKey, enabled }) {
  const [draft, setDraft] = useState(initialFilters);
  const [applied, setApplied] = useState(draft);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState("");
  const exportRef = useRef(null);
  const params = { from: applied.from, to: applied.to, q: applied.search.trim(), kind: applied.kind, status: applied.status, method: applied.method };
  const query = useReadApi({
    key: ["admin-report", sessionKey, report, params, page, pageSize],
    load: ({ signal }) => readReport(report, { ...params, page, pageSize }, signal),
    enabled,
  });
  const stats = query.failed ? null : query.data?.stats;
  const maxPage = Math.max(1, Math.ceil((stats?.total ?? 0) / pageSize));

  useEffect(() => {
    if (stats && page > maxPage) setPage(maxPage);
  }, [stats, page, maxPage]);
  useEffect(() => () => exportRef.current?.abort(), []);

  function cancelExport() {
    exportRef.current?.abort();
    exportRef.current = null;
    setExporting(false);
  }

  function apply(event) {
    event.preventDefault();
    if (!draft.from || !draft.to || draft.from > draft.to ||
        draft.to > analyticsToday() || Date.parse(draft.to) - Date.parse(draft.from) >= 366 * 86400000) {
      setNotice("Choose a valid date range of at most 366 days.");
      return;
    }
    cancelExport();
    setNotice("");
    setPage(1);
    if (page === 1 && JSON.stringify(draft) === JSON.stringify(applied)) void query.refresh();
    else setApplied(draft);
  }

  function reset() {
    cancelExport();
    const next = initialFilters();
    setDraft(next);
    setApplied(next);
    setPage(1);
    setNotice("");
  }

  async function exportReport() {
    if (exportRef.current || !stats?.total || query.fetching) return;
    const controller = new AbortController();
    exportRef.current = controller;
    setExporting(true);
    setNotice("");
    try {
      const result = await readReport(report, { ...params, page: 1, pageSize, export: "1" }, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.available || result.rows.length !== result.stats.total) throw new Error("Incomplete report export");
      const url = URL.createObjectURL(new Blob([reportCsv(result.rows, report === "all", true)], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "PayTeam-admin-" + report + "-" + applied.from + "-to-" + applied.to + ".csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(formatCount(result.rows.length) + " matching transactions exported.");
    } catch (error) {
      if (!controller.signal.aborted) setNotice(errorText(error));
    } finally {
      if (exportRef.current === controller) {
        exportRef.current = null;
        if (!controller.signal.aborted) setExporting(false);
      }
    }
  }

  const current = reportTypes.find((item) => item.key === report) || reportTypes[0];
  const includeWallet = current.key === "all";
  return (
    <section className="pt-reports" aria-labelledby="admin-report-title">
      <header className="pt-report-heading pt-title-group">
        <span className="pt-heading-icon">
          <BarChart3 size={26} aria-hidden="true" />
        </span>
        <div className="pt-report-title">
          <h1 id="admin-report-title">{current.label}</h1>
          <p>View, filter and export customer transaction records.</p>
        </div>
      </header>
      <section className="pt-metrics" aria-label="Report summary">
        {metrics.map((metric, index) => (
          <Metric key={metric.label} {...metric} value={stats?.[["total", "successful", "pending", "failed"][index]]} loading={query.loading} />
        ))}
      </section>
      <TransactionTrend report={current.key} sessionKey={sessionKey} enabled={enabled} />
      <TransactionReport includeWallet={includeWallet} draft={draft} setDraft={setDraft} query={query} page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} apply={apply} reset={reset} exportReport={exportReport} exporting={exporting} notice={notice} />
    </section>
  );
}
