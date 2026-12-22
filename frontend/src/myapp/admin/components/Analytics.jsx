import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  RefreshCw, CalendarDays, Activity, Users, Wallet, Coins, LayoutGrid, CreditCard,
} from "lucide-react";
import { useAdminMetric } from "../hooks/useAdminMetric";
import { useKycReviewDay } from "../hooks/useKycReviewDay";
import { fetchAnalyticsIntelligence } from "../services/adminApi";
import {
  analyticsToday, formatAnalyticsPeriod, formatAnalyticsTime, readAnalyticsRange,
} from "./analyticsDateRange";
import { ReportFilter } from "./ReportFilter.jsx";
import { DateRange } from "./analytics/DateRange.jsx";
import { Overview, Transactions } from "./analytics/Activity.jsx";
import { CustomerGrowth } from "./analytics/Customers.jsx";
import { Rewards } from "./analytics/Rewards.jsx";
import { Settlements } from "./analytics/Financials.jsx";
import { sampleAnalytics } from "./analytics/sampleData.js";
import { analyticsGateways, gatewayLabel, selectedGateway, supportsGatewayFilter } from "./analytics/gatewayScope.js";
import { analyticsView, tabs } from "./analytics/model.js";
import "./analytics.css";
import "./analyticsIntelligence.css";
import "./reportControls.css";

const views = {
  overview: Overview, transactions: Transactions, growth: CustomerGrowth, settlements: Settlements, rewards: Rewards,
};
const icons = [LayoutGrid, Activity, Users, Wallet, Coins];
const labels = ["Overview", "Transactions", "Customer Growth", "Settlements", "Rewards"];

export default function Analytics() {
  const [search, setSearch] = useSearchParams();
  const [sample, setSample] = useState(false);
  const today = analyticsToday(new Date(useKycReviewDay()));
  const view = analyticsView(search.get("view"));
  const gateway = selectedGateway(view, search.get("gateway"));
  const applied = readAnalyticsRange(search, today);
  const range = applied ?? { startDate: today, endDate: today };
  const metric = useAdminMetric("analytics-intelligence", fetchAnalyticsIntelligence, {
    params: { view, ...range, ...(gateway ? { gateway } : {}) },
    reuseInFlight: true, enabled: !sample,
  });
  const View = views[view];
  const preview = useMemo(() => sample ? sampleAnalytics(view, range, gateway) : null, [sample, view, gateway, range.startDate, range.endDate]);
  const data = sample ? preview : metric.data;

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
      <header className="analytics-page-heading pt-report-heading">
        <h1 id="analytics-heading">Analytics</h1>
        <div className="ai-heading">
          <div className="ai-controls pt-report-toolbar">
            <span className="pt-report-control pt-report-period">
              <CalendarDays size={15} aria-hidden="true"/>
              {formatAnalyticsPeriod(range)} · IST
            </span>
            <DateRange today={today} applied={applied} onApply={setRange}/>
            {supportsGatewayFilter(view)&&<ReportFilter label="Payment gateway" icon={CreditCard}
              value={gateway??""} options={[{value:"",label:"All PGs"},...analyticsGateways.map(code=>({value:code,label:gatewayLabel(code)}))]}
              onChange={code=>update({gateway:code||null})}/>}
            {applied && <button className="pt-report-control" onClick={() => setRange()}>Today</button>}
            <button type="button" className="pt-report-control" aria-pressed={sample} onClick={() => setSample(!sample)}>
              {sample ? "Show live data" : "Show sample data"}
            </button>
            <button className="pt-report-control pt-report-action" disabled={sample || metric.fetching} onClick={metric.retry}>
              <RefreshCw size={15} aria-hidden="true" className={metric.fetching ? "ai-spin" : ""}/>
              Refresh data
            </button>
          </div>
          {!sample && metric.data && (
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
              onClick={() => update({ view: tab, ...(supportsGatewayFilter(tab)?{}:{gateway:null}) })}>
              <Icon size={17} aria-hidden="true"/>{labels[i]}
            </button>
          );
        })}
      </nav>
      {gateway&&<p className="ai-scope-label"><strong>{gatewayLabel(gateway)}</strong> · Add Money only</p>}
      {sample && <div className="ai-sample-banner" role="status"><strong>Sample data</strong><span>Simulated full-day figures · Not live transactions</span></div>}
      {!sample && metric.failed && (
        <div role="alert" className="ai-glass ai-error">
          {metric.data
            ? "Refresh failed; showing the last available result."
            : "Analytics is unavailable. No figures are being estimated."}
          <button className="ai-button" onClick={metric.retry} disabled={metric.fetching}>Retry</button>
        </div>
      )}
      <div className="ai-content" aria-busy={!sample && metric.fetching} key={view + sample + (gateway??"")}>
        {!sample && metric.loading && !data ? (
          <div className="ai-glass ai-skeleton ai-chart-skeleton" role="status" aria-label="Loading analytics"/>
        ) : data ? <View data={data} sample={sample}/> : null}
      </div>
      <footer className="ai-footer">
        Asia/Kolkata · All amounts in INR
      </footer>
    </section>
  );
}
