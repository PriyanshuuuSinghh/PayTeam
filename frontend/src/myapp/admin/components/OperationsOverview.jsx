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
  Coins,
} from "lucide-react";
import { count } from "../../../components/workspace/format.js";
import { useAdminMetric } from "../hooks/useAdminMetric.js";
import { useKycReviewDay } from "../hooks/useKycReviewDay.js";
import { fetchDashboardActivity } from "../services/adminApi.js";
import {
  dashboardChart,
  dashboardDonut,
  dashboardOutcomes,
  dashboardRatio,
  formatDashboardPaise,
} from "./dashboardFinancialModel.js";
import { dashboardErrorMessage } from "./dashboardReadState.js";
import { analyticsToday, formatAnalyticsPeriod } from "./analyticsDateRange.js";
import { presetRange, analyticsRangeError } from "./dashboardActivityModel.js";
import { formatCoins } from "./analytics/rewardsModel.js";
import { volumeDelta } from "./analyticsChartModel.js";
import WalletSculpture from "./WalletSculpture.jsx";
import "./operationsOverview.css";

const percent = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const formatRate = (value) =>
  value === null ? "—" : percent.format(value) + "%";
const refreshTimeFormat = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "Asia/Kolkata",
});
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

function TransactionVolume({ transactions, window }) {
  const comparison = BigInt(transactions.previousPrincipalPaise) ? volumeDelta(transactions.successfulPrincipalPaise, transactions.previousPrincipalPaise).text+" · matched prior period" : "No successful principal in matched prior period";
  return (
    <article className="glass panel wallet-panel enter" aria-labelledby="fin-volume">
      <div className="wallet-top">
        <WalletSculpture />
        <h2 className="wallet-title" id="fin-volume">Total successful transaction amount</h2>
        <div className="wallet-amount"><Odometer value={formatDashboardPaise(transactions.successfulPrincipalPaise)}/></div>
        <p className="wallet-sub">{formatAnalyticsPeriod(window)} · INR</p>
        <div className="wallet-foot"><span>{comparison}</span></div>
      </div>
      <div className="wallet-rest">
        <div className="wallet-heading"><h3>Successful principal by service</h3></div>
        {transactions.services.map(service=><div className="volume-service" key={service.service}>
          <div className="volume-service-label"><span>{service.service}</span><strong>{formatDashboardPaise(service.successfulPrincipalPaise)}</strong></div>
          <div className="wallet-dist"><div className="wallet-segments"><span style={{width:dashboardRatio(service.successfulPrincipalPaise,transactions.successfulPrincipalPaise)+"%",background:"linear-gradient(145deg,#8fddff,#2c80d8)"}}/></div></div>
          <small className="note">{count.format(service.successful)} successful attempts</small>
        </div>)}
        <p className="note">Add Money wallet-credit principal, BBPS bill principal and funded DMT principal. Latest successful outcomes; not revenue or net cash flow.</p>
      </div>
    </article>
  );
}

function DailyTrend({ days }) {
  const [mode,setMode]=useState("successfulPrincipalPaise");
  const max=days.reduce((n,d)=>BigInt(d[mode])>n?BigInt(d[mode]):n,0n);
  const x=i=>42+i*590/Math.max(1,days.length-1);
  const y=d=>158-dashboardRatio(d[mode],max)*1.3;
  const points=days.map((d,i)=>[x(i),y(d)]);
  const path=points.map((p,i)=>(i?"L":"M")+p.join(" ")).join(" ");
  const area=points.length?path+" L"+points.at(-1)[0]+" 158 L"+points[0][0]+" 158 Z":"";
  const fmt=d=>mode==="attempts"?count.format(d.attempts):formatDashboardPaise(d.successfulPrincipalPaise);
  return <article className="glass panel enter daily-trend" aria-labelledby="fin-trend">
    <header className="phead"><div><h2 id="fin-trend">Daily transaction trend</h2><p className="subtitle">Initiated transactions by IST date · last day may be partial</p></div>
      <div className="switch" role="group" aria-label="Daily trend measure">
        <button type="button" aria-pressed={mode==="successfulPrincipalPaise"} onClick={()=>setMode("successfulPrincipalPaise")}>Volume</button>
        <button type="button" aria-pressed={mode==="attempts"} onClick={()=>setMode("attempts")}>Attempts</button>
      </div>
    </header>
    {days.length?<svg viewBox="0 0 650 190" className="daily-trend-chart" role="img" aria-label="Daily trend; exact values available below">
      <defs><linearGradient id="fin-daily-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#5ab9ee" stopOpacity=".45"/><stop offset="100%" stopColor="#8bd5f7" stopOpacity=".05"/></linearGradient></defs>
      {[28,71,114,158].map(v=><line key={v} x1="42" x2="632" y1={v} y2={v} stroke="currentColor" opacity=".15" strokeDasharray="4 4"/>)}
      <path d={area} fill="url(#fin-daily-area)"/><path d={path} fill="none" stroke="#237dcc" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
      {days.map((d,i)=><g key={d.date}><circle cx={x(i)} cy={y(d)} r="3.5" stroke="#237dcc" strokeWidth="2" fill="#e8f8ff"><title>{d.date+" · "+fmt(d)}</title></circle>
        {(i===0||i===days.length-1||i%Math.ceil(days.length/7)===0)&&<text x={x(i)} y="180" textAnchor="middle" fontSize="10" fill="currentColor">{d.date.slice(5)}</text>}
      </g>)}
      <text x="38" y="18" textAnchor="start" fontSize="10" fill="currentColor">{mode==="attempts"?count.format(max):formatDashboardPaise(max)}</text>
    </svg>:<p className="note">No elapsed time in the selected period.</p>}
    <details className="daily-values"><summary>Daily values</summary><div className="daily-table"><table><thead><tr><th>Date</th><th>Successful principal</th><th>Attempts</th><th>Day-over-day volume</th></tr></thead><tbody>{days.map((d,i)=><tr key={d.date}><th>{d.date}{d.partial?" (partial)":""}</th><td>{formatDashboardPaise(d.successfulPrincipalPaise)}</td><td>{count.format(d.attempts)}</td><td>{d.partial||!i||!BigInt(days[i-1].successfulPrincipalPaise)?"—":volumeDelta(d.successfulPrincipalPaise,days[i-1].successfulPrincipalPaise).text}</td></tr>)}</tbody></table></div></details>
  </article>;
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
          <p className="subtitle">Selected-period initiated transactions</p>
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
              : "No transactions in this period"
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
            ? "Attempted volume · selected period"
            : "Total attempts · selected period"}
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
            <b><Odometer value={value}/></b>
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
  const { customers, transactions: t, kyc, rewards, trend } = data;
  const activePercentage = customers.total
    ? dashboardRatio(customers.active, customers.total)
    : null;
  return (
    <>
      <div className="dashboard-core">
        <TransactionVolume transactions={t} window={data.window}/>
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
            label="Transactions"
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
              ? "No resolved transactions in period"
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
      <DailyTrend days={trend}/>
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
          detail="Flagged attempts in selected period"
          values={[["Flagged", count.format(t.reconciliationRequired)]]}
          delay={335}
        />
        <LowerCard
          icon={Coins}
          title="Rewards activity"
          detail="Transaction-linked coins credited in selected period"
          values={[
            ["Coins issued", formatCoins(rewards.coins)],
            ["Customers", count.format(rewards.customers)],
            ["Transactions", count.format(rewards.transactions)],
          ]}
          delay={380}
        />
      </section>
    </>
  );
}

export function OperationsOverview() {
  const today = analyticsToday(new Date(useKycReviewDay()));
  const [preset,setPreset]=useState("today");
  const [custom,setCustom]=useState(null);
  const [draft,setDraft]=useState(null);
  const [rangeError,setRangeError]=useState("");
  const range=presetRange(preset,today,custom);
  const result=useAdminMetric("dashboard-summary", fetchDashboardActivity, {
    params: range, reuseInFlight:true,
  });
  const [mode,setMode]=useState("volume");
  const data=result.data;
  const date=formatAnalyticsPeriod(range);
  function changePreset(value) {
    setRangeError("");
    if(value==="custom") {setDraft(custom??range);return;}
    setDraft(null);setPreset(value);
  }
  function applyRange(event) {
    event.preventDefault();
    const error=analyticsRangeError(draft,today);
    setRangeError(error);
    if(error)return;
    setCustom(draft);setPreset("custom");setDraft(null);
  }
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
            <select className="date dashboard-date-select" aria-label="Dashboard date range"
              value={draft?"custom":preset} onChange={e=>changePreset(e.target.value)}>
              <option value="today">Today</option><option value="yesterday">Yesterday</option>
              <option value="7">Last 7 days</option><option value="30">Last 30 days</option>
              <option value="custom">Custom range</option>
            </select>
            {preset==="custom"&&!draft&&<button type="button" className="replay" onClick={()=>changePreset("custom")}>Edit range</button>}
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
        {draft&&<form className="glass dashboard-range" onSubmit={applyRange}>
          {["startDate","endDate"].map((key,i)=><label key={key}>{i?"End date":"Start date"}<input type="date" max={today} required value={draft[key]} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>)}
          <button className="replay" type="submit">Apply range</button>
          <button className="replay" type="button" onClick={()=>setDraft(null)}>Cancel</button>
          {rangeError&&<span role="alert">{rangeError}</span>}
        </form>}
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
