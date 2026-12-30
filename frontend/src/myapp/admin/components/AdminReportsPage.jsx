import { Link } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import RouteSkeleton from "../../../routes/RouteSkeleton";
import api from "../../../api/axios";
import { refreshAdminData, useReadApi } from "../../../hooks/useReadApi.js";
import { useAuth } from "../../auth/useAuth.js";
import { invoiceMoney } from "../../services/add-money/payinInvoice.js";
import { reportDate, reportStatus, transactionDetail, reportCsv, pgStatusCheckMessage } from "../../reports/reportFormatting.js";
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
const unavailable = "This service has no confirmed reporting integration yet.";
const formatCount = value => value == null ? "—" : new Intl.NumberFormat("en-IN").format(value);
const errorText = error => error?.response?.data?.message || "Reports could not be loaded. Please try again.";

async function readReport(report, params, signal) {
  const response = await api.get("/admin/reports/" + report, { params, signal });
  const data = response.data?.data;
  if (!data || typeof data.available !== "boolean") throw new Error("Invalid report response");
  if (!Array.isArray(data.rows) || (data.available &&
    !["total", "successful", "pending", "failed"].every(key =>
      Number.isSafeInteger(data.stats?.[key]) && data.stats[key] >= 0))) {
    throw new Error("Invalid report response");
  }
  return data;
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

function TransactionReport({ includeWallet, draft, setDraft, query, page, setPage, pageSize, setPageSize, apply, reset, exportReport, exporting, notice }) {
  const [showFilters, setShowFilters] = useState(false);
  const [reportAction, setReportAction] = useState(null);
  const [actionNotice, setActionNotice] = useState("");
  const actionRequest = useRef(null);
  useEffect(() => () => actionRequest.current?.abort(), []);
  async function resolveBbps(row, action) {
    if (actionRequest.current || row.kind !== "bbps") return;
    if (action === "refund" && (row.rawStatus !== "FAILED" ||
      !/^\d+\.\d{2}$/.test(row.customerPayable ?? "") ||
      !window.confirm("Refund " + invoiceMoney(row.customerPayable) + " to the customer's main wallet (full original BBPS debit including scheme charge)?"))) return;
    const controller = new AbortController();
    actionRequest.current = controller;
    setReportAction("bbps:" + row.requestId);
    setActionNotice("");
    try {
      const { data } = await api.post("/admin/reports/bbps/" + encodeURIComponent(row.requestId) + "/" + action,
        {}, { signal: controller.signal, timeout: 70000 });
      if (controller.signal.aborted) return;
      const receipt = data?.data;
      if (receipt?.orderId !== row.requestId) throw new Error("Order mismatch");
      setActionNotice(receipt.status === "REFUNDED" ? "Full original debit refunded."
        : receipt.status === "FAILED" ? "Verified failure. Full refund is available."
        : receipt.status === "SUCCESS" ? "Payment confirmed."
        : "Payment remains pending. Do not issue another payment or refund.");
      await query.refresh();
    } catch {
      if (!controller.signal.aborted)
        setActionNotice("Could not complete the action. Refresh the report before trying again.");
    } finally {
      if (actionRequest.current === controller) {
        actionRequest.current = null;
        if (!controller.signal.aborted) setReportAction(null);
      }
    }
  }
  async function checkPgStatus(row) {
    if (actionRequest.current || row.kind !== "pg" || row.statusCheckAvailable !== true) return;
    const controller = new AbortController();
    actionRequest.current = controller;
    setReportAction("pg:" + row.requestId);
    setActionNotice("");
    try {
      const { data } = await api.post(
        "/admin/operations/reconciliation/check-status/PG/" + encodeURIComponent(row.requestId),
        {}, { signal: controller.signal, timeout: 70000 });
      if (controller.signal.aborted) return;
      if (data?.success !== true) throw new Error("Invalid status check response");
      setActionNotice(row.requestId + ": " + pgStatusCheckMessage(data.data, row.requestId));
    } catch (error) {
      if (!controller.signal.aborted)
        setActionNotice(row.requestId + ": " + (error?.response?.data?.code === "STATUS_CHECK_UNAVAILABLE"
          ? "Status check no longer available."
          : "Could not confirm the check. Review the latest report before retrying."));
    } finally {
      if (!controller.signal.aborted) {
        // Refresh the currently mounted report, even if its filters changed during the check.
        try {
          await refreshAdminData("admin-reports");
        } catch {
          if (!controller.signal.aborted) setActionNotice("Status check finished, but the report could not refresh. Click Refresh.");
        }
      }
      if (actionRequest.current === controller) {
        actionRequest.current = null;
        if (!controller.signal.aborted) setReportAction(null);
      }
    }
  }
  const data = query.failed ? null : query.data;
  const stats = data?.available ? data.stats : null;
  const rows = data?.available ? data.rows : [];
  const maxPage = Math.max(1, Math.ceil((stats?.total ?? 0) / pageSize));
  const change = (key, value) => setDraft((previous) => ({ ...previous, [key]: value }));
  const tableColumns = [...columns, ...(includeWallet ? ["Wallet balance"] : []), "Action"];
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
          {actionNotice && <p role="status" className="pt-report-notice">{actionNotice}</p>}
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
                  return (
                    <tr key={row.kind + "-" + row.id}>
                      <td><strong>{date}</strong><small>{time} IST</small></td>
                      <td>
                        <strong>{row.customerName || "—"}</strong>
                        <small>ID: {row.customerId || "—"}</small>
                      </td>
                      <td><strong>{row.service || "—"}</strong><small>{row.kind === "pg" ? transactionDetail(row) : row.kind === "bbps" ? "Inspay" : "Bank transfer"}</small></td>
                      <td><strong>TXN: {row.requestId || "—"}</strong><small>Provider: {row.providerReference || transactionDetail(row) || "—"}</small></td>
                      <td><strong>UTR: {row.bankReference || "—"}</strong><small>Method: {row.paymentMethod || "—"}</small></td>
                      <td>{invoiceMoney(row.amount)}{row.kind === "bbps" && row.customerPayable != null &&
                        <small>Original debit: {invoiceMoney(row.customerPayable)}</small>}</td>
                      <td data-tone={row.status === "SUCCESS" ? "success" : row.status === "FAILED" ? "danger" : "warning"}>
                        {reportStatus(row)}
                        {row.kind === "bbps" && ["PENDING", "FAILED"].includes(row.rawStatus) && (
                          <button type="button" className="pt-button" disabled={Boolean(reportAction) || (row.rawStatus === "FAILED" && !row.customerPayable)}
                            onClick={() => void resolveBbps(row, row.rawStatus === "FAILED" ? "refund" : "status")}>
                            {reportAction === "bbps:" + row.requestId ? "Processing…" : row.rawStatus === "FAILED" ? "Refund full debit" : "Check status"}
                          </button>
                        )}
                      </td>
                      {includeWallet && <td title="MAIN wallet balance after the latest ledger posting linked to this transaction" data-tone={row.mainWalletBalance == null ? "warning" : "success"}>{row.mainWalletBalance == null ? "Not available" : invoiceMoney(row.mainWalletBalance)}</td>}
                      <td>
                        <div className="pt-actions">
                          <Link className="pt-button" to={"/admin/reports/invoice?kind=" + encodeURIComponent(row.kind) + "&id=" + encodeURIComponent(row.id)}>View invoice</Link>
                          {row.kind === "pg" && row.statusCheckAvailable === true && (
                            <button type="button" className="pt-button" disabled={Boolean(reportAction) || query.fetching}
                              onClick={() => void checkPgStatus(row)}>
                              <RefreshCw size={14} aria-hidden="true" />
                              {reportAction === "pg:" + row.requestId ? "Checking…" : "Check Status"}
                            </button>
                          )}
                        </div>
                      </td>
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
    cacheMs: 15000,
    group: "admin-reports",
    reuseInFlight: true,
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

      <TransactionReport includeWallet={includeWallet} draft={draft} setDraft={setDraft} query={query} page={page} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} apply={apply} reset={reset} exportReport={exportReport} exporting={exporting} notice={notice} />
    </section>
  );
}
