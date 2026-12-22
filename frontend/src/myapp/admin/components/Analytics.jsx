import { useSearchParams } from "react-router-dom";
import {
  RefreshCw, CalendarDays, Activity, CreditCard, Users, Wallet, BarChart3, Coins,
} from "lucide-react";
import { useAdminMetric } from "../hooks/useAdminMetric";
import { useKycReviewDay } from "../hooks/useKycReviewDay";
import { fetchAnalyticsIntelligence } from "../services/adminApi";
import {
  analyticsToday, formatAnalyticsPeriod, formatAnalyticsTime, readAnalyticsRange,
} from "./analyticsDateRange";
import { DateRange } from "./analytics/DateRange.jsx";
import { Overview, Explore } from "./analytics/Activity.jsx";
import { Payments } from "./analytics/Payments.jsx";
import { Customers } from "./analytics/Customers.jsx";
import { Rewards } from "./analytics/Rewards.jsx";
import { Financials } from "./analytics/Financials.jsx";
import { tabs } from "./analytics/model.js";
import "./analytics.css";
import "./analyticsIntelligence.css";

const views = {
  overview: Overview, payments: Payments, customers: Customers,
  financials: Financials, explore: Explore, rewards: Rewards,
};
const icons = [Activity, CreditCard, Users, Wallet, BarChart3, Coins];

export default function Analytics() {
  const [search, setSearch] = useSearchParams();
  const today = analyticsToday(new Date(useKycReviewDay()));
  const view = tabs.includes(search.get("view")) ? search.get("view") : "overview";
  const applied = readAnalyticsRange(search, today);
  const range = applied ?? { startDate: today, endDate: today };
  const metric = useAdminMetric("analytics-intelligence", fetchAnalyticsIntelligence, {
    params: { view, ...range },
    reuseInFlight: true,
  });
  const View = views[view];

  function update(values) {
    const next = new URLSearchParams(search);
    for (const [key, value] of Object.entries(values)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    setSearch(next, { replace: true });
  }

  function setRange(range) {
    update(range ?? { startDate: null, endDate: null });
  }

  return (
    <section className="analytics-page ai-page" aria-labelledby="analytics-heading">
      <header className="analytics-page-heading">
        <h1 id="analytics-heading">Analytics</h1>
        <div className="ai-heading">
          <div className="ai-controls">
            <span className="ai-period">
              <CalendarDays size={15} aria-hidden="true"/>
              {formatAnalyticsPeriod(range)} · IST
            </span>
            <DateRange today={today} applied={applied} onApply={setRange}/>
            {applied && <button className="ai-button" onClick={() => setRange()}>Today</button>}
            <button className="ai-button" disabled={metric.fetching} onClick={metric.retry}>
              <RefreshCw size={15} aria-hidden="true" className={metric.fetching ? "ai-spin" : ""}/>
              Refresh
            </button>
          </div>
          {metric.data && (
            <small>
              Updated <time dateTime={metric.data.asOf}>{formatAnalyticsTime(metric.data.asOf)} IST</time>
            </small>
          )}
        </div>
      </header>
      <nav className="ai-tabs" aria-label="Analytics views">
        {tabs.map((tab, i) => {
          const Icon = icons[i];
          return (
            <button key={tab} aria-current={view === tab ? "page" : undefined}
              onClick={() => update({ view: tab })}>
              <Icon size={17} aria-hidden="true"/>{tab}
            </button>
          );
        })}
      </nav>
      {metric.failed && (
        <div role="alert" className="ai-glass ai-error">
          {metric.data
            ? "Refresh failed; showing the last available result."
            : "Analytics is unavailable. No figures are being estimated."}
          <button className="ai-button" onClick={metric.retry} disabled={metric.fetching}>Retry</button>
        </div>
      )}
      <div className="ai-content" aria-busy={metric.fetching} key={view}>
        {metric.loading && !metric.data ? (
          <div className="ai-stats" role="status" aria-label="Loading analytics">
            {Array.from({ length: 4 }, (_, i) => <div key={i} className="ai-glass ai-skeleton"/>)}
          </div>
        ) : metric.data ? <View data={metric.data}/> : null}
      </div>
      <footer className="ai-footer">
        Asia/Kolkata · INR · Latest recorded outcomes for the selected initiation cohort unless stated otherwise
      </footer>
    </section>
  );
}
