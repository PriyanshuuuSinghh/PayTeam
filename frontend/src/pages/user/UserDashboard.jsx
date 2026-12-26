import React from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useOutletContext,
} from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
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
import { useCustomerServices } from "../../myapp/services/useCustomerServices.js";
import { services } from "../../myapp/services/serviceCatalog.js";
import { count, formatCoins, formatMoney } from "../../components/workspace/format";
import FormDialog from "../../components/workspace/FormDialog";
import Odometer from "../../components/common/Odometer.jsx";
import CustomerWalletCard from "../../myapp/wallet/CustomerWalletCard.jsx";
import { customerPanelMotion } from "../../myapp/dashboard/customerPageMotion.js";
import { paymentServices, customerServiceCatalog } from "../../myapp/services/customerServiceCatalog.js";
import CustomerServiceTile from "../../myapp/services/CustomerServiceTile.jsx";
import { useAuth } from "../../myapp/auth/useAuth.js";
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
const refreshTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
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

const MotionLink = motion.create(Link);

function Panel({ className = "", order = 0, reduced, children, to, ...props }) {
  const Surface = to ? MotionLink : motion.section;
  return (
    <Surface
      {...(to ? { to } : {})}
      {...customerPanelMotion(reduced, order + 1)}
      className={`ptg-panel ${className}`}
      {...props}
    >
      {children}
    </Surface>
  );
}
function AnimatedValue({ value, format }) {
  return value == null ? "—" : <Odometer value={format(value)} rollOnChange />;
}
function Metric({
  title,
  icon: Icon,
  value,
  format,
  caption,
  reward,
  order,
  reduced,
  to,
}) {
  return (
    <Panel
      reduced={reduced}
      order={order}
      to={to}
      className={`ptg-metric${reward ? " ptg-savings" : ""}${to ? " ptg-coins-link" : ""}`}
    >
      <span className="ptg-dashboard-metric-icon">
        <Icon aria-hidden="true" />
      </span>
      <div className="ptg-dashboard-metric-copy">
        <h2>{title}</h2>
        <strong className="ptg-metric-value">
          <AnimatedValue value={value} format={format} />
        </strong>
        <p className="ptg-metric-caption">{caption}</p>
        {to && <span className="ptg-coins-link-label">View history <ArrowUpRight size={13} aria-hidden="true" /></span>}
      </div>
    </Panel>
  );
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
  userName,
}) {
  const reduced = useReducedMotion();
  const approved = kyc.status === "approved";
  const f = approved ? financials : unavailableFinancials;
  const recent = Array.isArray(f.transactions)
    ? f.transactions.slice(0, 5)
    : null;
  return (
    <div
      className="ptg-dashboard ptg-refined-dashboard"
      data-kyc-approved={approved}
    >
      <motion.header className="ptg-dashboard-heading" {...customerPanelMotion(reduced)}>
        <div>
          <h1>Dashboard</h1>
          {userName && <p>Welcome back, {userName}</p>}
        </div>
        {approved && refresh && (
          <div className="ptg-dashboard-refresh">
            <span role="status">
              {refresh.failed
                ? refresh.updatedAt
                  ? "Refresh failed — last confirmed data"
                  : "Dashboard data unavailable"
                : refresh.updatedAt
                  ? "Last confirmed " +
                    refreshTime.format(new Date(refresh.updatedAt)) +
                    " IST"
                  : "Loading dashboard data…"}
            </span>
            <button
              type="button"
              className="ptg-pill"
              onClick={refresh.retry}
              disabled={refresh.loading}
              aria-label={
                refresh.failed ? "Retry dashboard" : "Refresh dashboard"
              }
              title={refresh.failed ? "Retry dashboard" : "Refresh dashboard"}
            >
              <RefreshCw aria-hidden="true" />
            </button>
          </div>
        )}
      </motion.header>
      <KycNotice kyc={kyc} retryKyc={retryKyc} />
      <div className="ptg-dashboard-top">
        <CustomerWalletCard balance={f.balance} settlementBalance={f.settlementBalance} available={available} approved={approved} />
        <div className="ptg-metrics">
          <Metric
            reduced={reduced}
            order={1}
            title="Monthly Transactions"
            icon={ArrowDownUp}
            value={f.monthTransactionCount}
            format={formatCount}
            caption={
              f.monthTransactionCount == null
                ? "Data unavailable"
                : "This month (IST) · all statuses"
            }
          />
          <Metric
            reduced={reduced}
            order={2}
            title="Spent This Month"
            icon={IndianRupee}
            value={f.monthSpent}
            format={formatAmount}
            caption={
              f.monthSpent == null
                ? "Data unavailable"
                : "Recorded wallet spending"
            }
          />
          <Metric
            reduced={reduced}
            order={3}
            title="Total Coins Earned"
            to={approved ? "/user/coins" : undefined}
            icon={Coins}
            reward
            value={f.coinsCredited}
            format={formatCoins}
            caption={
              f.coinsCredited == null
                ? "Data unavailable"
                : "Lifetime coins credited"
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
            reduced={reduced}
            order={4}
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
                <CustomerServiceTile key={service.key} service={service} available={available} approved={approved} />
              ))}
            </div>
          </Panel>
          <Panel
            className="ptg-transactions-panel"
            id="transactions"
            tabIndex={-1}
            reduced={reduced}
            order={6}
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
            {recent?.length ? (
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
          <Panel className="ptg-trends-panel" reduced={reduced} order={5}>
            <header className="ptg-panel-head">
              <div>
                <h2>Transaction Activity</h2>
                <p>Confirmed Add Money, payouts and BBPS · IST</p>
              </div>
              <span className="ptg-chart-period">Last 7 Days</span>
            </header>
            <TrendChart series={f.trend} reduced={reduced} />
          </Panel>
          <Panel className="ptg-month-panel" reduced={reduced} order={7}>
            <header className="ptg-panel-head">
              <div>
                <h2>Monthly Spending</h2>
                <p>Recorded wallet spending · IST</p>
              </div>
              <span className="ptg-chart-period">
                Total <strong>{formatAmount(f.monthSpent)}</strong>
              </span>
            </header>
            <div className="ptg-month-breakdown">
              <MonthSummary
                categories={f.categories}
                total={f.monthSpent}
                reduced={reduced}
              />
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

export default function UserDashboard() {
  const result = useOutletContext();
  const { user } = useAuth();
  const status = result.failed
    ? "error"
    : result.loading
      ? "loading"
      : result.data?.view === "approved"
        ? "approved"
        : result.data?.status || "error";
  const available = useCustomerServices(status === "approved");
  const summary = result.summary;
  const financials =
    status === "approved"
      ? (summary.data ?? unavailableFinancials)
      : unavailableFinancials;
  const refresh =
    status === "approved"
      ? {
          failed: summary.failed,
          updatedAt: summary.updatedAt,
          loading: summary.fetching,
          retry: summary.refresh,
        }
      : null;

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
        userName={user?.name}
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
