import { useEffect, useRef, useState } from "react";
import RouteSkeleton from "../../routes/RouteSkeleton";
import { useReadApi } from "../../hooks/useReadApi.js";
import { Link } from "react-router-dom";
import {
  ArrowLeftRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CreditCard,
  Copy,
  Download,
  FileText,
  ListFilter,
  RefreshCw,
  Search,
  Wallet,
  XCircle,
} from "lucide-react";
import api from "../../api/axios";
import { useAuth } from "../auth/useAuth.js";
import { customerReportPages } from "./reportPages";
import { invoiceMoney, invoicePath } from "../services/add-money/payinInvoice";
import { bbpsInvoicePath } from "../services/bbps/bbpsPaymentView.js";
import { dmtInvoicePath } from "../services/payout/transaction/dmtInvoice.js";
import {
  initialReportFilters,
  reportDate,
  reportStatus,
  transactionDetail,
  walletDisplay,
  reportCsv,
} from "./reportFormatting";
import "./customerReports.css";

const metrics = [
  {
    key: "total",
    label: "Total Transactions",
    Icon: ArrowLeftRight,
    tone: "neutral",
  },
  {
    key: "successful",
    label: "Successful",
    Icon: CheckCircle2,
    tone: "success",
  },
  { key: "pending", label: "Pending", Icon: Clock3, tone: "warning" },
  { key: "failed", label: "Failed", Icon: XCircle, tone: "danger" },
];
const number = new Intl.NumberFormat("en-IN");
const count = (n) => (n == null ? "—" : number.format(n));
const errorText = (error) =>
  error?.response?.data?.message ||
  "Reports could not be loaded. Please try again.";
async function readReport(report, params, signal) {
  const response = await api.get("/customer/reports/" + report, {
    params,
    signal,
  });
  const data = response.data?.data;
  if (
    !data ||
    typeof data.available !== "boolean" ||
    !Array.isArray(data.rows) ||
    (data.available && (!data.stats || !Number.isSafeInteger(data.stats.total)))
  )
    throw new Error("Invalid report response");
  return data;
}
function Metric({ metric, stats }) {
  const { key, label, Icon, tone } = metric;
  const value = stats?.[key];
  const caption =
    value == null
      ? "Data unavailable"
      : key === "total"
        ? "Matching transactions"
        : `${stats.total ? ((100 * value) / stats.total).toFixed(1) : "0.0"}% of matching transactions`;
  return (
    <article className="ptg-panel ptg-metric ptr-metric">
      <div className="ptg-metric-label">
        <Icon aria-hidden="true" data-tone={tone} />
        <h2>{label}</h2>
      </div>
      <strong className="ptg-metric-value">{count(value)}</strong>
      <p className="ptg-metric-caption">{caption}</p>
    </article>
  );
}
function Row({ row, includeWallet, copyReference }) {
  const [date, time] = reportDate(row.createdAt);
  const wallet = includeWallet ? walletDisplay(row.walletDelta) : null;
  const invoice =
    row.kind === "pg"
      ? invoicePath(row.requestId)
      : row.kind === "bbps" ? bbpsInvoicePath(row.requestId) : dmtInvoicePath(row.id);
  return (
    <tr>
      <td>
        <strong>{date}</strong>
        {time && <small>{time} IST</small>}
      </td>
      <td>
        <span className="ptg-table-service">
          {row.kind === "pg" ? (
            <Wallet aria-hidden="true" />
          ) : row.kind === "bbps" ? (
            <CreditCard aria-hidden="true" />
          ) : (
            <ArrowUpRight aria-hidden="true" />
          )}
          {row.service}
        </span>
      </td>
      <td>
        <strong>{row.kind === "bbps" ? "Credit card bill payment" : row.kind === "pg" ? "Wallet top-up" : "Payout transfer"}</strong>
        <small>
          {transactionDetail(row)}
          {row.paymentMethod ? " · " + row.paymentMethod : ""}
        </small>
      </td>
      <td>
        <div className="ptr-reference">
          <div>
            <strong>TXN: {row.requestId}</strong>
            <small>Provider: {row.providerReference || "Not issued"}</small>
            {row.bankReference && <small>UTR: {row.bankReference}</small>}
          </div>
          <button
            type="button"
            className="ptr-copy"
            aria-label="Copy PayTeam reference"
            title="Copy PayTeam reference"
            onClick={() => copyReference(row.requestId)}
          >
            <Copy size={15} />
          </button>
        </div>
      </td>
      <td className="ptg-amount">{invoiceMoney(row.amount)}</td>
      <td>
        <span
          className="ptg-status ptr-status"
          data-tone={
            row.status === "SUCCESS"
              ? "success"
              : row.status === "FAILED"
                ? "danger"
                : "warning"
          }
        >
          {reportStatus(row)}
        </span>
      </td>
      {includeWallet && (
        <td className="ptg-amount" data-tone={wallet.tone}>
          {wallet.text}
        </td>
      )}
      <td><Link to={invoice} className="ptr-invoice">View invoice</Link></td>
    </tr>
  );
}
export default function CustomerReportsPage({ report = "all" }) {
  const { user, sessionTag } = useAuth();
  const current =
    customerReportPages.find((page) => page.key === report) ||
    customerReportPages[0];
  const includeWallet = report === "all";
  const [draft, setDraft] = useState(initialReportFilters);
  const [applied, setApplied] = useState(draft);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [showFilters, setShowFilters] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState("");
  const exportRef = useRef(null);
  const query = useReadApi({
    cacheMs: 15000,
    reuseInFlight: true,
    key: [
      "customer-reports",
      sessionTag,
      user?.id,
      report,
      applied,
      page,
      pageSize,
    ],
    load: ({ signal }) =>
      readReport(report, { ...applied, page, pageSize }, signal),
    enabled: Boolean(user?.id),
  });
  const data = query.failed ? null : query.data;
  const stats = data?.available ? data.stats : null;
  const rows = data?.available ? data.rows : [];
  const maxPage = Math.max(1, Math.ceil((stats?.total ?? 0) / pageSize));
  const loading = query.fetching;
  const unavailable = data?.available === false;
  useEffect(() => {
    if (stats && page > maxPage) setPage(maxPage);
  }, [stats, page, maxPage]);
  useEffect(
    () => () => {
      exportRef.current?.abort();
      exportRef.current = null;
    },
    [],
  );
  function change(key, value) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }
  function cancelExport() {
    exportRef.current?.abort();
    exportRef.current = null;
    setExporting(false);
  }
  function apply(event) {
    event.preventDefault();
    setNotice("");
    if (
      !draft.from ||
      !draft.to ||
      draft.from > draft.to ||
      (Date.parse(draft.to) - Date.parse(draft.from)) / 86400000 >= 366
    ) {
      setNotice("Choose a valid date range of at most 366 days.");
      return;
    }
    cancelExport();
    setPage(1);
    setShowFilters(false);
    const next = { ...draft, q: draft.q.trim() };
    if (page === 1 && JSON.stringify(next) === JSON.stringify(applied))
      void query.refresh();
    else setApplied(next);
  }
  async function copyReference(reference) {
    try {
      await navigator.clipboard.writeText(reference);
      setNotice("PayTeam reference copied.");
    } catch {
      setNotice("Copy unavailable. Select and copy the reference manually.");
    }
  }
  async function exportReport() {
    if (!stats?.total || exporting || loading) return;
    const controller = new AbortController();
    exportRef.current = controller;
    setExporting(true);
    setNotice("");
    try {
      const result = await readReport(
        report,
        { ...applied, page: 1, pageSize, export: "1" },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!result.available || result.rows.length !== result.stats.total)
        throw new Error("Incomplete report export");
      const url = URL.createObjectURL(
        new Blob([reportCsv(result.rows, includeWallet)], {
          type: "text/csv;charset=utf-8",
        }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `PayTeam-${report}-${applied.from}-to-${applied.to}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`${count(result.rows.length)} matching transactions exported.`);
    } catch (error) {
      if (!controller.signal.aborted) setNotice(errorText(error));
    } finally {
      if (exportRef.current === controller) {
        exportRef.current = null;
        setExporting(false);
      }
    }
  }
  return (
    <section className="ptr-page" aria-labelledby="ptr-title">
      <div className="ptr-page-heading">
        <header className="ptg-panel-head">
          <BarChart3 className="ptg-summary-icon" aria-hidden="true" />
          <div>
            <h1 id="ptr-title">{current.label}</h1>
            <p>View, filter and export your own transaction reports.</p>
          </div>
        </header>
        {data && (
          <small className="ptr-updated">
            {query.fetching ? "Refreshing · last confirmed " : "Updated "}
            {new Intl.DateTimeFormat("en-IN", {
              timeZone: "Asia/Kolkata",
              timeStyle: "short",
            }).format(query.updatedAt)}{" "}
            IST
          </small>
        )}
      </div>
      <div className="ptr-metrics">
        {metrics.map((metric) => (
          <Metric key={metric.key} metric={metric} stats={stats} />
        ))}
      </div>
      {includeWallet && (
        <p className="ptr-coverage">
          Coverage: Payment Gateway, Payout and BBPS records. Offline
          credit-card reporting is not connected yet.
        </p>
      )}
      <section
        className="ptg-panel ptr-report-panel"
        aria-label="Transaction report"
      >
        <form onSubmit={apply}>
          <div className="ptr-panel-heading">
            <header className="ptg-panel-head">
              <FileText aria-hidden="true" />
              <div>
                <h2>Transaction Report</h2>
                <p>
                  {stats
                    ? `${count(stats.total)} total records`
                    : "Search and filter your transaction records"}{" "}
                  · {applied.from} to {applied.to} (IST)
                </p>
              </div>
            </header>
            <div className="ptr-dates">
              <label>
                From
                <input
                  type="date"
                  required
                  value={draft.from}
                  max={draft.to || undefined}
                  onChange={(e) => change("from", e.target.value)}
                />
              </label>
              <label>
                To
                <input
                  type="date"
                  required
                  value={draft.to}
                  min={draft.from || undefined}
                  onChange={(e) => change("to", e.target.value)}
                />
              </label>
              <button
                type="submit"
                className="ptg-pill ptr-primary"
                disabled={loading}
              >
                <RefreshCw size={16} /> Fetch
              </button>
            </div>
          </div>
          <div className="ptr-table-surface">
            <div className="ptr-toolbar">
              <label className="ptr-search">
                <Search size={18} aria-hidden="true" />
                <input
                  aria-label="Search transactions"
                  placeholder="Search by Txn ID, service or amount…"
                  title="Press Enter to search"
                  maxLength={120}
                  value={draft.q}
                  onChange={(e) => change("q", e.target.value)}
                />
              </label>
              <div className="ptr-actions">
                <span
                  className="ptr-total"
                  title="Sum of transaction amounts in the applied filters, including all selected statuses. Not wallet balance or settled volume."
                >
                  {stats ? invoiceMoney(stats.value) : "—"}
                  <small>Filtered value</small>
                </span>
                <button
                  type="button"
                  className="ptg-pill"
                  title="Export all matching records (up to 5,000)"
                  onClick={exportReport}
                  disabled={!stats?.total || exporting || loading}
                >
                  <Download size={16} />
                  {exporting ? "Exporting…" : "Export"}
                </button>
                <button
                  type="button"
                  className="ptg-pill"
                  disabled={loading}
                  onClick={() => {
                    cancelExport();
                    setNotice("");
                    void query.refresh();
                  }}
                >
                  <RefreshCw size={16} /> Refresh
                </button>
                <button
                  type="button"
                  className="ptg-pill"
                  aria-expanded={showFilters}
                  aria-controls="ptr-filters"
                  onClick={() => setShowFilters((value) => !value)}
                >
                  <ListFilter size={16} /> Filters
                </button>
              </div>
            </div>
            {showFilters && (
              <div id="ptr-filters" className="ptr-filters">
                <label>
                  Transaction status
                  <select
                    value={draft.status}
                    onChange={(e) => change("status", e.target.value)}
                  >
                    <option value="all">All statuses</option>
                    <option value="SUCCESS">Successful</option>
                    <option value="PENDING">Pending / review</option>
                    <option value="FAILED">
                      Failed / reversed / cancelled
                    </option>
                  </select>
                </label>
                {includeWallet && (
                  <label>
                    Service
                    <select
                      value={draft.kind}
                      onChange={(e) => change("kind", e.target.value)}
                    >
                      <option value="all">All connected services</option>
                      <option value="pg">Payment Gateway</option>
                      <option value="payout">Payout</option>
                      <option value="bbps">BBPS</option>
                    </select>
                  </label>
                )}
                <button
                  type="submit"
                  className="ptg-pill ptr-primary"
                  disabled={loading}
                >
                  Apply filters
                </button>
                <button
                  type="button"
                  className="ptg-pill"
                  onClick={() => {
                    setDraft(initialReportFilters());
                    setNotice(
                      "Default filters restored. Select Fetch to apply.",
                    );
                  }}
                >
                  Reset filters
                </button>
              </div>
            )}
            {notice && (
              <p className="ptr-notice" role="status">
                {notice}
              </p>
            )}
            <div className="ptg-table-scroll ptr-scroll" aria-busy={loading}>
              <table>
                <thead>
                  <tr>
                    {[
                      "Date & Time",
                      "Service",
                      "Transaction Details",
                      "Reference Details",
                      "Amount",
                      "Status",
                      ...(includeWallet ? ["Wallet"] : []),
                      "Invoice",
                    ].map((label) => (
                      <th scope="col" key={label}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.length ? (
                    rows.map((row) => (
                      <Row
                        key={`${row.kind}:${row.id}`}
                        row={row}
                        includeWallet={includeWallet}
                        copyReference={copyReference}
                      />
                    ))
                  ) : (
                    <tr>
                      <td colSpan={includeWallet ? 8 : 7} className="ptg-table-empty">
                        {loading ? (
                          <RouteSkeleton compact message="Loading transactions…" />
                        ) : (
                          <>
                            <FileText aria-hidden="true" />
                            <strong>
                              {query.failed
                                ? "Report unavailable"
                                : unavailable
                                  ? "Reporting source not connected"
                                  : "No transactions found"}
                            </strong>
                            <span>
                              {query.failed
                                ? errorText(query.error)
                                : unavailable
                                  ? "This service has no confirmed reporting integration yet."
                                  : "Choose a different date range or adjust the filters."}
                            </span>
                          </>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <footer className="ptr-pagination">
              <span>
                {stats?.total && rows.length
                  ? `Showing ${count((page - 1) * pageSize + 1)}–${count((page - 1) * pageSize + rows.length)} of ${count(stats.total)} records`
                  : stats
                    ? `0 of ${count(stats.total)} records`
                    : "Records unavailable"}
              </span>
              <div>
                <label>
                  Rows per page
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                  >
                    {[10, 25, 50, 100].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <button
                  className="ptg-pill"
                  type="button"
                  aria-label="Previous page"
                  disabled={loading || page <= 1 || !stats}
                  onClick={() => setPage((n) => n - 1)}
                >
                  <ChevronLeft size={17} />
                </button>
                <span>
                  Page {page} of {stats ? maxPage : "—"}
                </span>
                <button
                  className="ptg-pill"
                  type="button"
                  aria-label="Next page"
                  disabled={loading || !stats || page >= maxPage}
                  onClick={() => setPage((n) => n + 1)}
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            </footer>
          </div>
        </form>
        {includeWallet && (
          <p className="ptr-footnote">
            Wallet shows the net amount actually posted to the main-wallet
            ledger for that transaction (including cashback or reversals). A
            dash means no linked ledger entry. Pending reservations are not
            final settlement.
          </p>
        )}
      </section>
    </section>
  );
}
