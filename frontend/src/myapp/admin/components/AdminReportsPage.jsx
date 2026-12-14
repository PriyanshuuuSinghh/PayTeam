import { useEffect, useRef, useState } from "react";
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
  { label: "Total Transactions", icon: Wallet },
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
      typeof point.date === "string" && Number.isSafeInteger(point.successful) && point.successful >= 0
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

function TransactionTrend({ report, sessionKey, enabled }) {
  const [range, setRange] = useState(chartRanges[0]);
  const dates = trendDates(range);
  const query = useReadApi({
    key: ["admin-report-trend", sessionKey, report, dates],
    load: ({ signal }) => readReport(report, { ...dates, trend: "1" }, signal),
    enabled,
  });
  const points = query.failed ? [] : query.data?.daily ?? [];
  const max = Math.max(1, ...points.map(point => point.successful));
  return (
    <section className="pt-panel pt-trend" aria-label="Transaction trend">
      <header className="pt-panel-heading">
        <div>
          <h2>Transaction Trend</h2>
          <p>Successful transaction count · {range} (IST)</p>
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
        <div className="pt-trend-bars" role="img" aria-label="Daily successful transaction counts">
          {points.map(point => (
            <div key={point.date} className="pt-trend-day" title={point.date + ": " + point.successful + " successful"}>
              <span>{point.successful}</span>
              <div className="pt-trend-track">
                <div style={{ height: (100 * point.successful / max) + "%" }} />
              </div>
              <small>{point.date.slice(5)}</small>
            </div>
          ))}
        </div>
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
                <option disabled>BBPS</option>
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
                      <td>{invoiceMoney(row.amount)}</td>
                      <td data-tone={row.status === "SUCCESS" ? "success" : row.status === "FAILED" ? "danger" : "warning"}>{reportStatus(row)}</td>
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
