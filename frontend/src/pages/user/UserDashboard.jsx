import React, { memo, useEffect, useState } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useOutletContext,
} from "react-router-dom";
import { useReducedMotion } from "motion/react";
import {
  ArrowDownUp,
  IndianRupee,
  Coins,
  History,
  ArrowRight,
  ArrowUpRight,
  ShieldAlert,
  Clock,
  RefreshCw,
  X,
} from "lucide-react";
import { useCustomerServiceAvailability } from "../../myapp/services/useCustomerServices.js";
import { services } from "../../myapp/services/serviceCatalog.js";
import { count, formatMoney } from "../../components/workspace/format";
import FormDialog from "../../components/workspace/FormDialog";
import Odometer from "../../components/common/Odometer.jsx";
import CustomerWalletCard from "../../myapp/wallet/CustomerWalletCard.jsx";
import { dashboardPresentation, DASHBOARD_REVEAL_WINDOW_MS } from "../../myapp/dashboard/dashboardPresentation.js";
import { paymentServices, customerServiceCatalog } from "../../myapp/services/customerServiceCatalog.js";
import CustomerServiceTile from "../../myapp/services/CustomerServiceTile.jsx";
import {
  TrendChart,
  MonthSummary,
} from "../../myapp/dashboard/DashboardCharts.jsx";

// Presentation-only contract. No fabricated balances, transactions or analytics.
// Null means unavailable; balances come from the owner-scoped payment overview.
const unavailableFinancials = Object.freeze({
  balance: null,
  settlementBalance: null,
  monthTransactionCount: null,
  monthSpent: null,
  coinsCredited: null,
  trend: null,
  categories: null,
  transactions: null,
});

const formatAmount = (value) => formatMoney(value) ?? "—";
const formatCount = (value) => (value == null ? "—" : count.format(value));
const formatCoins = (value) => {
  if (value == null) return "—";
  const [whole, fraction = ""] = String(value).split(".");
  const decimal = fraction.replace(/0+$/, "");
  return count.format(BigInt(whole)) + (decimal ? "." + decimal : "");
};
function transactionLabel(row) {
  if (row.service === "Payout") return "Bank Transfer";
  if (row.service === "Credit card bill payment") return "Credit Card Bill";
  return row.service;
}
function transactionIcon(row) {
  if (row.service === "Add Money") return paymentServices[0];
  if (row.service === "Credit card bill payment") return paymentServices[2];
  return paymentServices[1];
}

function Panel({ className = "", children, ...props }) {
  return <section className={`ptg-panel ${className}`} {...props}>{children}</section>;
}

function Skeleton({ className = "" }) {
  return <span className={`ptg-skeleton ${className}`} aria-hidden="true" />;
}

function AnimatedValue({ value, format, loading }) {
  if (value == null) return loading ? <Skeleton className="ptg-skeleton-value" /> : "—";
  const formatted = format(value);
  return <Odometer value={formatted} rollOnChange />;
}

const Metric = memo(function Metric({ title, icon: Icon, value, format, caption, reward, loading }) {
  return (
    <Panel
      className={`ptg-metric${reward ? " ptg-savings" : ""}`}
      aria-busy={loading}
    >
      <span className="ptg-dashboard-metric-icon"><Icon aria-hidden="true" /></span>
      <div className="ptg-dashboard-metric-copy">
        <h2>{title}</h2>
        <strong className="ptg-metric-value">
          <AnimatedValue value={value} format={format} loading={loading} />
        </strong>
        <p className="ptg-metric-caption">{loading && value == null ? "Loading…" : caption}</p>
      </div>
    </Panel>
  );
});

function TransactionSkeleton() {
  return (
    <div className="ptg-recent-table-scroll" aria-hidden="true">
      <table className="ptg-recent-table">
        <thead><tr>{["Service", "Date", "Amount", "Status"].map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{Array.from({ length: 5 }, (_, index) => (
          <tr key={index}>
            <td><div className="ptg-recent-service"><Skeleton className="ptg-skeleton-icon" /><Skeleton /></div></td>
            <td><Skeleton /></td><td><Skeleton /></td><td><Skeleton /></td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function MonthSkeleton() {
  return <>
    <div className="ptg-donut ptg-skeleton-ring" aria-hidden="true" />
    <div className="ptg-category-list" aria-hidden="true">
      {["Payouts", "BBPS", "Verification fees"].map(label => (
        <div key={label}><Skeleton className="ptg-skeleton-icon" /><span>{label}</span><Skeleton /></div>
      ))}
    </div>
  </>;
}

function TrendSkeleton() {
  return <div className="ptg-trend" aria-hidden="true">
    <div className="ptg-chart-axis">{Array.from({length: 4}, (_, i) => <Skeleton key={i} />)}</div>
    <div className="ptg-chart-body"><div className="ptg-chart-plot ptg-skeleton-plot" /><div className="ptg-chart-months"><Skeleton /></div></div>
  </div>;
}

function useDashboardPresentation(approved, summary, servicePending) {
  const [released, setReleased] = useState(false);
  const state = dashboardPresentation({
    approved,
    denied: summary.denied,
    released,
    balancesPending: summary.balancesPending,
    analyticsPending: summary.analyticsPending,
    servicesPending: servicePending,
  });
  useEffect(() => {
    if (!approved || summary.denied) {
      setReleased(false);
      return;
    }
    if (released) return;
    if (!state.hold) {
      setReleased(true);
      return;
    }
    // Start the small coordination window only when one financial read settles.
    // Slow services never participate; a hung read cannot hold the other indefinitely.
    if (summary.balancesPending && summary.analyticsPending) return;
    const timer = setTimeout(() => setReleased(true), DASHBOARD_REVEAL_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [approved, summary.denied, released, state.hold, summary.balancesPending, summary.analyticsPending]);
  return state;
}

function KycNotice({ kyc, retryKyc }) {
  if (kyc.status === "approved" || kyc.status === "loading") return null;
  const review = ["submitted", "under_review"].includes(kyc.status);
  const error = kyc.status === "error";
  const title = error
    ? "KYC status unavailable"
    : review
      ? "KYC application under review"
      : kyc.status === "rejected"
        ? "Your KYC application needs attention"
        : "Complete your identity verification";
  return (
    <div className="ptg-kyc-notice" role="status">
      <span className="ptg-notice-icon">
        {review ? <Clock /> : <ShieldAlert />}
      </span>
      <div>
        <strong>{title}</strong>
        <p>
          {error
            ? "We could not verify your status. Payments remain unavailable."
            : review
              ? "You can check the progress of your application."
              : "Complete the required steps to become eligible for payment services."}
        </p>
      </div>
      {error ? (
        <button className="ptg-pill" type="button" onClick={retryKyc}>
          <RefreshCw /> Retry
        </button>
      ) : (
        <Link className="ptg-pill" to="/kyc">
          View KYC <ArrowRight />
        </Link>
      )}
    </div>
  );
}

// Financial values are read-only, owner-scoped snapshots. Never infer balance
// movements from transaction status or enable services before KYC approval.
export function DashboardContent({
  available = {},
  financials = unavailableFinancials,
  kyc,
  retryKyc,
  refresh,
  balancesLoading = false,
  analyticsLoading = false,
  servicesLoading = false,
  balancesStale = false,
  analyticsStale = false,
}) {
  const reduced = useReducedMotion();
  const approved = kyc.status === "approved";
  const f = approved ? { ...unavailableFinancials, ...financials } : unavailableFinancials;
  const recent = Array.isArray(f.transactions)
    ? f.transactions.slice(0, 5)
    : null;
  return (
    <div
      className="ptg-dashboard ptg-refined-dashboard ptg-coordinated-dashboard"
      data-kyc-approved={approved}
    >
      <h1 className="ptg-dashboard-visually-hidden">Dashboard</h1>
      {approved && refresh && <span className="ptg-dashboard-visually-hidden" role="status">
        {refresh.failed
          ? refresh.updatedAt ? "Some dashboard data is unavailable — last confirmed values shown" : "Dashboard data unavailable"
          : refresh.loading ? "Refreshing dashboard data…" : "Dashboard data confirmed"}
      </span>}
      <KycNotice kyc={kyc} retryKyc={retryKyc} />
      <div className="ptg-dashboard-top">
        <CustomerWalletCard balance={f.balance} settlementBalance={f.settlementBalance} available={available} approved={approved} loading={balancesLoading} stale={balancesStale} coordinated />
        <div className="ptg-metrics">
          <Metric

            title="Total Coins Earned"
            icon={Coins}
            reward
            loading={analyticsLoading}
            value={f.coinsCredited}
            format={formatCoins}
            caption={
              f.coinsCredited == null
                ? "Data unavailable"
                : analyticsStale ? "Last confirmed · refresh failed" : "Lifetime coins credited"
            }
          />
          <Metric

            loading={analyticsLoading}
            title="Monthly Transactions"
            icon={ArrowDownUp}
            value={f.monthTransactionCount}
            format={formatCount}
            caption={
              f.monthTransactionCount == null
                ? "Data unavailable"
                : analyticsStale ? "Last confirmed · refresh failed" : "This month (IST) · all statuses"
            }
          />
          <Metric

            loading={analyticsLoading}
            title="Spent This Month"
            icon={IndianRupee}
            value={f.monthSpent}
            format={formatAmount}
            caption={
              f.monthSpent == null
                ? "Data unavailable"
                : analyticsStale ? "Last confirmed · refresh failed" : "Recorded wallet spending"
            }
          />
        </div>
      </div>
      <div className="ptg-dashboard-body">
        <div className="ptg-dashboard-primary">
          <Panel
            className="ptg-services-panel"
            id="services"
            tabIndex={-1}

          >
            <header className="ptg-panel-head">
              <div>
                <h2>Quick Services</h2>
              </div>
              <Link className="ptg-pill" to="/user/services">
                View All Services <ArrowRight aria-hidden="true" />
              </Link>
            </header>
            <div className="ptg-service-grid ptg-quick-service-grid">
              {customerServiceCatalog.slice(0, 8).map((service) => (
                <CustomerServiceTile key={service.key} service={service} available={available} approved={approved} directoryStatus={servicesLoading && service.to && !available[service.key] ? "checking" : undefined} />
              ))}
            </div>
          </Panel>
          <Panel
            className="ptg-transactions-panel"
            aria-busy={analyticsLoading}
            id="transactions"
            tabIndex={-1}

          >
            <header className="ptg-panel-head">
              <div>
                <h2>Recent Transactions</h2>
              </div>
              {approved && (
                <Link className="ptg-pill" to="/user/reports">
                  View all <ArrowUpRight aria-hidden="true" />
                </Link>
              )}
            </header>
            {analyticsLoading && !recent ? <TransactionSkeleton /> : recent?.length ? (
              <div className="ptg-recent-table-scroll">
                <table className="ptg-recent-table">
                  <thead>
                    <tr>
                      <th scope="col">Service</th>
                      <th scope="col">Date</th>
                      <th scope="col">Amount</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((row) => {
                      const { icon: Icon } = transactionIcon(row);
                      const label = transactionLabel(row);
                      return (
                        <tr key={row.id} className="ptg-recent-row">
                          <td>
                            <div className="ptg-recent-service">
                              <span className="ptg-recent-icon">
                                <Icon aria-hidden="true" />
                              </span>
                              {row.invoiceUrl ? (
                                <Link
                                  className="ptg-recent-reference"
                                  to={row.invoiceUrl}
                                  title={row.description}
                                  aria-label={`View ${label} transaction ${row.description}`}
                                >
                                  {label}
                                </Link>
                              ) : (
                                <strong>{label}</strong>
                              )}
                            </div>
                          </td>
                          <td>{row.date}</td>
                          <td className="ptg-amount">
                            {formatAmount(row.amount)}
                          </td>
                          <td>
                            <span
                              className="ptg-status"
                              data-status={row.status}
                            >
                              {row.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="ptg-table-empty ptg-dashboard-empty">
                <History aria-hidden="true" />
                <strong>
                  {recent
                    ? "No transactions yet"
                    : "Transaction history unavailable"}
                </strong>
                <span>
                  {recent
                    ? "Your payments will appear here."
                    : "Confirmed transaction history could not be loaded."}
                </span>
              </div>
            )}
          </Panel>
        </div>
        <div className="ptg-dashboard-analytics">
          <Panel className="ptg-month-panel" aria-busy={analyticsLoading}>
            <header className="ptg-panel-head">
              <div>
                <h2>Monthly Spending</h2>
                <p>{analyticsStale ? "Last confirmed spending · refresh failed" : "Recorded wallet spending · IST"}</p>
              </div>
              <span className="ptg-chart-period">
                Total <strong>{analyticsLoading && f.monthSpent == null ? <Skeleton /> : formatAmount(f.monthSpent)}</strong>
              </span>
            </header>
            <div className="ptg-month-breakdown">
              {analyticsLoading && f.categories == null ? <MonthSkeleton /> : <MonthSummary
                categories={f.categories}
                total={f.monthSpent}
                reduced={reduced}
              />}
            </div>
          </Panel>
          <Panel className="ptg-trends-panel" aria-busy={analyticsLoading}>
            <header className="ptg-panel-head">
              <div>
                <h2>Transaction Activity</h2>
                <p>{analyticsStale ? "Last confirmed activity · refresh failed" : "Confirmed Add Money, payouts and BBPS · IST"}</p>
              </div>
              <span className="ptg-chart-period">Last 7 Days</span>
            </header>
            {analyticsLoading && f.trend == null ? <TrendSkeleton /> : <TrendChart series={f.trend} reduced={reduced} />}
          </Panel>
        </div>
      </div>
    </div>
  );
}

export default function UserDashboard() {
  const result = useOutletContext();
  const status = result.failed
    ? "error"
    : result.loading
      ? "loading"
      : result.data?.view === "approved"
        ? "approved"
        : result.data?.status || "error";
  const summary = result.summary;
  const approved = status === "approved" && !summary.denied;
  const availability = useCustomerServiceAvailability(approved);
  const servicePending = approved && availability.status === "idle";
  const presentation = useDashboardPresentation(approved, summary, servicePending);
  const available = approved ? availability.flags : {};
  const financials = approved && !presentation.hold
    ? (summary.data ?? unavailableFinancials)
    : unavailableFinancials;
  const refresh = status === "approved" ? {
    failed: summary.failed,
    updatedAt: summary.updatedAt,
    loading: summary.fetching,
  } : null;

  // Preserve legacy workspace search links to services not on the new dashboard.
  const location = useLocation();
  const navigate = useNavigate();
  let serviceName;
  try {
    const hash = decodeURIComponent(location.hash.slice(1));
    if (hash.startsWith("service-")) serviceName = hash.slice(8);
  } catch {
    /* Ignore malformed hashes. */
  }
  const action = services.some(
    (service) => service.name === serviceName && serviceName !== "BBPS",
  )
    ? serviceName
    : null;
  const close = () => {
    navigate(
      {
        pathname: location.pathname,
        search: location.search,
        hash: "#services",
      },
      { replace: true },
    );
  };
  return (
    <>
      <DashboardContent
        available={available}
        financials={financials}
        kyc={{ status }}
        retryKyc={result.refresh}
        refresh={refresh}
        balancesLoading={status === "loading" || presentation.balancesLoading}
        analyticsLoading={status === "loading" || presentation.analyticsLoading}
        servicesLoading={presentation.servicesLoading}
        balancesStale={summary.balancesStale}
        analyticsStale={summary.analyticsStale}
      />
      {action && (
        <FormDialog title={action} close={close}>
          <div className="ptg-dialog-inner">
            <header>
              <h2>{action}</h2>
              <button
                className="gw-round"
                type="button"
                aria-label="Close dialog"
                onClick={close}
              >
                <X size={18} />
              </button>
            </header>
            <p>
              {status === "approved"
                ? "This payment capability is not enabled yet. No money will be moved."
                : status === "loading" || status === "error"
                  ? "Your verification status could not be confirmed. Payments remain unavailable."
                  : "Payment services require KYC approval, scheme eligibility and an enabled payment integration."}
            </p>
            {status !== "approved" &&
              status !== "loading" &&
              status !== "error" && (
                <Link className="ptg-pill" to="/kyc">
                  View KYC <ArrowRight />
                </Link>
              )}
            <button className="ptg-pill" type="button" onClick={close}>
              Close
            </button>
          </div>
        </FormDialog>
      )}
    </>
  );
}
