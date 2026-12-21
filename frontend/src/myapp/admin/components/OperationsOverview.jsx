import { useState } from "react";
import RouteSkeleton from "../../../routes/RouteSkeleton.jsx";
import {
  CalendarDays,
  RefreshCw,
  Users,
  ArrowLeftRight,
  Percent,
  IndianRupee,
  ShieldCheck,
  ClipboardList,
  Wallet,
} from "lucide-react";
import { count, formatMoney } from "../../../components/workspace/format.js";
import { useAdminMetric } from "../hooks/useAdminMetric.js";
import { useKycReviewDay } from "../hooks/useKycReviewDay.js";
import { fetchDashboardSummary } from "../services/adminApi.js";
import {
  dashboardChart,
  dashboardDonut,
  dashboardOutcomes,
  dashboardRatio,
  dashboardWalletDistribution,
  formatDashboardPaise,
} from "./dashboardFinancialModel.js";
import { dashboardErrorMessage } from "./dashboardReadState.js";
import WalletSculpture from "./WalletSculpture.jsx";
import "./operationsOverview.css";

const percent = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const formatRate = (value) =>
  value === null ? "—" : percent.format(value) + "%";
const money = (value) => formatMoney(value) ?? "—";
const dayFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const refreshTimeFormat = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "Asia/Kolkata",
});
const walletKeys = [
  ["MAIN", "main"],
  ["PG", "pg"],
  ["QR", "qr"],
  ["Settlement", "settlement"],
];
const walletColors = ["#287de5", "#57c0e9", "#5bbca8", "#9586cc"];

function Odometer({ value }) {
  // Roll each digit with CSS transforms only. Screen readers receive the final
  // formatted value once; reduced motion disables the reels' animations.
  return (
    <span className="num" aria-label={value}>
      <span className="digit-display" aria-hidden="true">
        {Array.from(value).map((character, index) =>
          /[0-9]/.test(character) ? (
            <span className="digit" key={index}>
              <span
                className="reel"
                style={{
                  "--digit": Number(character),
                  "--delay": Math.min(index * 32, 240) + "ms",
                }}
              >
                {Array.from({ length: 10 }, (_, number) => (
                  <i key={number}>{number}</i>
                ))}
              </span>
            </span>
          ) : (
            <span className="char" key={index}>
              {character}
            </span>
          ),
        )}
      </span>
    </span>
  );
}

function Metric({ label, icon: Icon, value, children, delay = 0 }) {
  return (
    <article className="glass metric enter" style={{ "--entry": delay + "ms" }}>
      <div className="metric-top">
        {label}
        <span className="micon">
          <Icon size={16} aria-hidden="true" />
        </span>
      </div>
      <div className="value">
        <Odometer value={value} />
      </div>
      <div className="detail">{children}</div>
    </article>
  );
}

function WalletPanel({ wallet }) {
  const distribution = dashboardWalletDistribution(wallet);
  const main = distribution?.[0].percent;
  return (
    <article
      className="glass panel wallet-panel enter"
      aria-labelledby="fin-wallet"
    >
      <div className="wallet-top">
        <WalletSculpture />
        <h2 className="wallet-title" id="fin-wallet">
          Total wallet balance
        </h2>
        <div className="wallet-amount">
          <Odometer value={money(wallet.totalBalance)} />
        </div>
        <p className="wallet-sub">
          {wallet.totalBalance === null
            ? "Unavailable · Missing customer wallets"
            : "MAIN + PG + QR + settlement · Current balance"}
        </p>
        <div className="wallet-foot">
          <span>Excludes locked funds</span>
          <span>INR</span>
        </div>
      </div>
      <div className="wallet-rest">
        <div className="wallet-heading">
          <h3>Wallet breakdown</h3>
          <span className="mini">
            {main != null
              ? percent.format(main) + "% MAIN"
              : wallet.missingWalletCount
                ? "Known wallets only"
                : "Distribution unavailable"}
          </span>
        </div>
        <div
          className="wallet-dist"
          role="img"
          aria-label={
            distribution
              ? distribution
                  .map(
                    (x) =>
                      walletKeys[x.index][0] +
                      " " +
                      percent.format(x.percent) +
                      "%",
                  )
                  .join(", ")
              : "Wallet distribution unavailable"
          }
        >
          {distribution && (
            <div className="wallet-segments">
              {distribution.map((x) => (
                <span
                  key={x.index}
                  style={{
                    width: x.width + "%",
                    backgroundColor: walletColors[x.index],
                  }}
                />
              ))}
            </div>
          )}
        </div>
        <div className="balances">
          {walletKeys.map(([label, key]) => (
            <div className="balance-item" key={key}>
              <span>{label}</span>
              <b>{money(wallet.balances[key])}</b>
            </div>
          ))}
        </div>
        <div className="divider">
          <h3 className="movement-title">
            MAIN wallet movements <span className="mini">· Today</span>
          </h3>
          <div className="moves">
            {[
              ["↓ Credits", "credits", "good"],
              ["↑ Debits", "debits", ""],
              ["± Adjustments", "adjustments", ""],
            ].map(([label, key, color]) => (
              <div
                className="movement"
                key={key}
                title={wallet.today[key + "Basis"]}
              >
                <span>{label}</span>
                <b className={color}>{money(wallet.today[key])}</b>
              </div>
            ))}
          </div>
          <p className="note" style={{ marginTop: 9 }}>
            Gross posted ledger movements · Not net cash flow
          </p>
        </div>
      </div>
    </article>
  );
}

function OutcomeChart({ transactions: t }) {
  const outcomes = dashboardOutcomes(t);
  const gradient = dashboardDonut(outcomes, t.total);
  const largest = outcomes
    .filter((item) => !item.subset)
    .reduce((a, b) => (a.value >= b.value ? a : b));
  return (
    <article
      className="glass panel enter"
      style={{ "--entry": "130ms" }}
      aria-labelledby="fin-outcomes"
    >
      <header className="phead">
        <div>
          <h2 id="fin-outcomes">Transaction outcomes</h2>
          <p className="subtitle">Today's initiated transactions</p>
        </div>
        <span className="hint">{count.format(t.total)} total</span>
      </header>
      <div className="donut-area">
        <div
          className="donut"
          role="img"
          aria-label={
            t.total
              ? outcomes
                  .filter((item) => !item.subset)
                  .map((item) => item.label + ": " + count.format(item.value))
                  .join(", ")
              : "No transactions today"
          }
        >
          {gradient && (
            <div className="donut-fill" style={{ "--segments": gradient }} />
          )}
          <div className="donut-inner">
            <strong>
              <Odometer value={count.format(t.total)} />
            </strong>
            <small>Total attempts</small>
            <span
              className={
                "caption " +
                (largest.key === "unresolved"
                  ? "pending"
                  : largest.key === "successful"
                    ? "good"
                    : "")
              }
            >
              {t.total
                ? percent.format(dashboardRatio(largest.value, t.total)) +
                  "% " +
                  largest.label.toLowerCase()
                : "No transactions"}
            </span>
          </div>
        </div>
      </div>
      <div className="legend">
        {outcomes.map((item) => (
          <div className="leg" key={item.key}>
            <i
              className="dot"
              style={{ background: item.color }}
              aria-hidden="true"
            />
            {item.label}
            <b>{count.format(item.value)}</b>
          </div>
        ))}
      </div>
      <p className="divider note">
        *Refunds are included in failed payments. Reconciliation-flagged records
        are included in unresolved.
      </p>
    </article>
  );
}

function ServiceActivity({ services, mode, setMode }) {
  const chart = dashboardChart(services, mode);
  return (
    <article
      className="glass panel chart-panel enter"
      style={{ "--entry": "190ms" }}
      aria-labelledby="fin-services"
    >
      <header className="phead">
        <div>
          <h2 id="fin-services">Service activity</h2>
          <p className="subtitle">Add Money, BBPS and funded DMT</p>
        </div>
        <div className="switch" role="group" aria-label="Chart measure">
          {["volume", "attempts"].map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              {value === "volume" ? "Volume" : "Attempts"}
            </button>
          ))}
        </div>
      </header>
      <div className="bar-header">
        <div className="chart-amount">{chart.total}</div>
        <span className="chart-detail">
          {mode === "volume"
            ? "Attempted volume today"
            : "Total attempts today"}
        </span>
      </div>
      <div className="chart" key={mode}>
        <div className="y-axis">
          {chart.ticks.map((tick, index) => (
            <span key={index}>{tick}</span>
          ))}
        </div>
        <div className="chart-body">
          <div
            className="gridlines"
            style={{ "--divisions": chart.ticks.length - 1 }}
          />
          <div className="columns">
            {chart.bars.map((bar) => (
              <div
                className="column"
                key={bar.name}
                tabIndex={0}
                aria-label={
                  bar.name +
                  ": " +
                  bar.value +
                  ", success rate " +
                  (bar.rate === null ? "unavailable" : formatRate(bar.rate))
                }
                style={{ "--pct": bar.percent }}
              >
                <div className={"fill" + (bar.empty ? " zero" : "")} />
                <span className="bar-tooltip">
                  {bar.value} · Rate {formatRate(bar.rate)}
                </span>
                <span className="x-label">{bar.name}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="service-summary">
        {chart.bars.map((bar) => (
          <div key={bar.name}>
            {bar.unresolved
              ? count.format(bar.unresolved) + " unresolved"
              : count.format(bar.attempts) + " attempts"}
            <b>{bar.value}</b>
          </div>
        ))}
      </div>
      <p className="note">
        {services.every((s) => s.successRate === null)
          ? "All service success rates are unavailable until an outcome resolves."
          : "Success rates use resolved outcomes. DMT excludes unfunded attempts."}
      </p>
    </article>
  );
}

function LowerCard({ icon: Icon, title, detail, values, delay }) {
  return (
    <article className="glass lower enter" style={{ "--entry": delay + "ms" }}>
      <div className="badge-icon">
        <Icon size={21} aria-hidden="true" />
      </div>
      <div>
        <h3>{title}</h3>
        <p>{detail}</p>
      </div>
      <div className="values">
        {values.map(([label, value]) => (
          <div key={label}>
            <b>{value}</b>
            <span>{label}</span>
          </div>
        ))}
      </div>
    </article>
  );
}

// Export the view separately so a fixture can verify the exact financial UI
// without accessing an admin session or creating payment records.
export function DashboardFinancialContent({ data, mode, setMode }) {
  const { customers, transactions: t, wallet, kyc } = data;
  const activePercentage = customers.total
    ? dashboardRatio(customers.active, customers.total)
    : null;
  return (
    <>
      <div className="dashboard-core">
        <WalletPanel wallet={wallet} />
        <section className="metrics" aria-label="Key dashboard metrics">
          <Metric
            label="Total customers"
            icon={Users}
            value={count.format(customers.total)}
          >
            <span className="good">
              <b>{count.format(customers.active)} active</b>
            </span>
            {activePercentage !== null && (
              <>
                {" "}
                · {percent.format(activePercentage)}%
                <span className="active-track">
                  <b style={{ width: activePercentage + "%" }} />
                </span>
              </>
            )}
          </Metric>
          <Metric
            label="Transactions today"
            icon={ArrowLeftRight}
            value={count.format(t.total)}
            delay={50}
          >
            <span className="amber">
              ● {count.format(t.unresolved)} unresolved
            </span>{" "}
            · {count.format(t.successful)} successful
          </Metric>
          <Metric
            label="Attempted volume"
            icon={IndianRupee}
            value={formatDashboardPaise(t.volumePaise)}
            delay={100}
          >
            Includes unresolved attempts · Not revenue
          </Metric>
          <Metric
            label="Success rate"
            icon={Percent}
            value={formatRate(t.successRate)}
            delay={150}
          >
            {t.successRate === null
              ? "No resolved transactions today"
              : "Resolved outcomes only"}
          </Metric>
        </section>
        <section className="middle" aria-label="Financial charts">
          <OutcomeChart transactions={t} />
          <ServiceActivity
            services={t.services}
            mode={mode}
            setMode={setMode}
          />
        </section>
      </div>
      <section className="bottom" aria-label="Customer operations">
        <LowerCard
          icon={ShieldCheck}
          title="KYC review"
          detail="Current application status"
          values={[
            ["Pending", count.format(kyc.pending)],
            ["Under review", count.format(kyc.underReview)],
          ]}
          delay={290}
        />
        <LowerCard
          icon={ClipboardList}
          title="Reconciliation required"
          detail="Flagged attempts initiated today"
          values={[["Flagged", count.format(t.reconciliationRequired)]]}
          delay={335}
        />
        <LowerCard
          icon={Wallet}
          title="Wallet status"
          detail={
            wallet.missingWalletCount
              ? "Known customer wallets only"
              : "Current customer balances"
          }
          values={[
            ["Missing", count.format(wallet.missingWalletCount)],
            ["Locked", money(wallet.balances.locked)],
          ]}
          delay={380}
        />
      </section>
    </>
  );
}

export function OperationsOverview() {
  const day = useKycReviewDay();
  const result = useAdminMetric("dashboard-summary", fetchDashboardSummary, {
    params: { day },
    reuseInFlight: true,
  });
  const [mode, setMode] = useState("volume");
  const data = result.data;
  const date = data
    ? dayFormat.format(new Date(data.window.date + "T00:00:00Z"))
    : "Today";
  return (
    <div className="payteam-admin-glass">
      <section
        className="pt-fin-dashboard"
        aria-labelledby="fin-heading"
        aria-busy={result.fetching}
      >
        <header className="page-head">
          <h1 id="fin-heading">Dashboard</h1>
          <div className="actions">
            <span className="date">
              <CalendarDays size={15} aria-hidden="true" />
              {date} · IST
            </span>
            <button
              className="replay"
              type="button"
              disabled={result.fetching}
              onClick={result.retry}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {result.fetching
                ? data ? "Refreshing…" : "Loading…"
                : result.failed ? "Retry" : "Refresh data"}
            </button>
          </div>
        </header>
        {result.failed && !result.fetching && (
          <div className="read-state glass" role="alert">
            {dashboardErrorMessage(result.error)}
            {data
              ? " Showing the last successful response (stale)."
              : " No financial data is available."}
          </div>
        )}
        {data ? (
          <div
            className="financial-body anim"
            key={result.at?.getTime() ?? data.window.start}
          >
            <DashboardFinancialContent
              data={data}
              mode={mode}
              setMode={setMode}
            />
          </div>
        ) : result.fetching ? (
          <RouteSkeleton message="Loading page…" />
        ) : null}
        <footer className="footer">
          <span>
            {result.at
              ? (result.stale ? "Stale · " : "") +
                "Updated " +
                refreshTimeFormat.format(result.at) +
                " IST"
              : ""}
          </span>
          <span>Asia/Kolkata · All amounts in INR</span>
        </footer>
      </section>
    </div>
  );
}
