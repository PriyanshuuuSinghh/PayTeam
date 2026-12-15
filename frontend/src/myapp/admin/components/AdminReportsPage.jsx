import { useState } from "react";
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
const chartRanges = [
  "Last 7 Days",
  "Today",
  "Yesterday",
  "Last 30 Days",
  "This Month",
];
const unavailable = "Admin reporting data source is not connected yet.";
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
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - 6 * 86400000)
    .toISOString()
    .slice(0, 10);
  return { from, to, search: "", kind: "all", status: "all", method: "all" };
}

function Metric({ label, icon: Icon, tone }) {
  return (
    <article className={`pt-metric ${tone || ""}`}>
      <span className="pt-metric-icon">
        <Icon size={22} aria-hidden="true" />
      </span>
      <div>
        <h2>{label}</h2>
        <strong>—</strong>
        <p>Data unavailable</p>
      </div>
    </article>
  );
}

function TransactionTrend() {
  const [range, setRange] = useState(chartRanges[0]);
  return (
    <section className="pt-panel pt-trend" aria-label="Transaction trend">
      <header className="pt-panel-heading">
        <div>
          <h2>Transaction Trend</h2>
          <p>Verified transaction volume · {range} (IST)</p>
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
      <div className="pt-chart-empty">
        <BarChart3 size={26} aria-hidden="true" />
        <strong>Trend data unavailable</strong>
        <span>
          Transaction volume will appear when the reporting source is connected.
        </span>
      </div>
    </section>
  );
}

// Layout only until the owner-authorized admin reporting API exists. Do not
// reuse the customer endpoint, fabricate financial records or imply a refresh.
function TransactionReport({ includeWallet }) {
  const [draft, setDraft] = useState(initialFilters);
  const [showFilters, setShowFilters] = useState(false);
  const [pageSize, setPageSize] = useState(50);
  const change = (key, value) =>
    setDraft((previous) => ({ ...previous, [key]: value }));
  const tableColumns = includeWallet ? [...columns, "Wallet"] : columns;
  const today = analyticsToday();
  return (
    <section
      className="pt-panel pt-report-panel"
      aria-label="Transaction report"
    >
      <form onSubmit={(event) => event.preventDefault()}>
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
            <button
              className="pt-button pt-primary"
              type="submit"
              disabled
              title={unavailable}
            >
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
              <span
                className="pt-total"
                title="Filtered transaction value unavailable"
              >
                ₹ —<small>Filtered value</small>
              </span>
              <button
                className="pt-button"
                type="button"
                disabled
                title={unavailable}
              >
                <Download size={16} aria-hidden="true" /> Export
              </button>
              <button
                className="pt-button"
                type="button"
                disabled
                title={unavailable}
              >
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
          <div
            id="pt-admin-report-filters"
            className="pt-filters"
            hidden={!showFilters}
          >
            {includeWallet && (
              <label>
                Service
                <select
                  value={draft.kind}
                  onChange={(event) => change("kind", event.target.value)}
                >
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
                <option>BBPS</option>
                <option>Credit Card (Offline)</option>
              </select>
            </label>
            <button
              className="pt-button pt-primary"
              type="submit"
              disabled
              title={unavailable}
            >
              Apply filters
            </button>
            <button
              className="pt-button"
              type="button"
              onClick={() => setDraft(initialFilters())}
            >
              Reset filters
            </button>
          </div>
          <div
            className="pt-table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Transaction table"
          >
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
                <tr>
                  <td colSpan={tableColumns.length}>
                    <div className="pt-no-data">
                      <FileText size={32} aria-hidden="true" />
                      <strong>Reporting data unavailable</strong>
                      <span>
                        {unavailable} Transaction records and exports will be
                        available once it is connected.
                      </span>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <footer className="pt-pagination">
            <span>Records unavailable</span>
            <div>
              <label>
                Rows per page
                <select
                  value={pageSize}
                  onChange={(event) => setPageSize(Number(event.target.value))}
                >
                  {[10, 25, 50, 100].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <button
                className="pt-button"
                type="button"
                disabled
                aria-label="Previous page"
              >
                <ChevronLeft size={17} />
              </button>
              <span>Page 1 of —</span>
              <button
                className="pt-button"
                type="button"
                disabled
                aria-label="Next page"
              >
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
  const current =
    reportTypes.find((item) => item.key === report) || reportTypes[0];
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
        {metrics.map((metric) => (
          <Metric key={metric.label} {...metric} />
        ))}
      </section>
      <TransactionTrend key={`trend-${current.key}`} />
      <TransactionReport key={current.key} includeWallet={includeWallet} />
    </section>
  );
}
