import { useState } from "react";
import { ArrowUpRight, CalendarDays, ChevronDown, Clock3, IndianRupee, Percent } from "lucide-react";
import { Popover } from "@base-ui/react/popover";
import { Card, CardContent } from "../../../components/ui/card";
import { count } from "../../../components/workspace/format";
import { useAdminMetric } from "../hooks/useAdminMetric";
import { fetchAnalyticsSummary } from "../services/adminApi";
import { MetricFreshness } from "./MetricFreshness";
import { AnalyticsCharts, AnalyticsChartsSkeleton } from "./AnalyticsCharts";
import { formatInrPaise } from "./analyticsChartModel";
import { analyticsRangeError, analyticsToday, formatAnalyticsPeriod } from "./analyticsDateRange";
import { buildAnalyticsSample } from "./analyticsSample";
import "./analytics.css";

const SHOW_ANALYTICS_SAMPLE_DATA = true;
const refreshInterval = 60_000;
const formatSuccessRate = (rate) => rate == null ? "—" : `${rate.toFixed(1)}%`;
const metrics = [
  { title: "Successful volume", Icon: IndianRupee, tone: "teal", value: (t) => formatInrPaise(t.successfulVolumePaise),
    detail: () => "Top-up principal on successful requests" },
  { title: "Top-up requests", Icon: ArrowUpRight, tone: "blue", value: (t) => count.format(t.topUpRequests),
    detail: () => "Requests created in this period" },
  { title: "Success rate", Icon: Percent, tone: "teal", value: (t) => formatSuccessRate(t.successRate),
    detail: (t) => `${count.format(t.successfulRequests)} successful of ${count.format(t.topUpRequests)} requests` },
  { title: "Unresolved requests", Icon: Clock3, tone: "amber", value: (t) => count.format(t.unresolvedRequests),
    detail: () => "Awaiting a final outcome" },
];

function DateRange({ window, applied, onApply }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [rangeError, setRangeError] = useState("");
  const dates = draft ?? window ?? applied ?? { startDate: "", endDate: "" };
  const period = formatAnalyticsPeriod(window ?? applied);

  function onOpenChange(next) {
    setOpen(next);
    if (next) {
      setDraft(null);
      setRangeError("");
    }
  }

  function applyRange(event) {
    event.preventDefault();
    const error = analyticsRangeError(dates, analyticsToday());
    setRangeError(error);
    if (error) return;
    onApply({ startDate: dates.startDate, endDate: dates.endDate });
    setOpen(false);
  }

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger className="analytics-filter">
        <CalendarDays aria-hidden="true" size={15} />
        <span>Date range</span>
        <strong>{period}</strong>
        <ChevronDown aria-hidden="true" size={14} />
      </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner align="start" sideOffset={8} collisionPadding={12} className="z-50">
            <Popover.Popup className="analytics-range-popup">
              <Popover.Title className="text-sm font-semibold">Date range</Popover.Title>
              <form noValidate onSubmit={applyRange} aria-label="Analytics date range" className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {[["startDate", "Start date"], ["endDate", "End date"]].map(([key, label]) => (
                    <label key={key} className="grid min-w-0 gap-1 text-xs font-semibold">
                      {label}
                      <input type="date" name={key} value={dates[key]} max={analyticsToday()}
                        aria-describedby="analytics-range-hint"
                        onChange={(event) => {
                          const value = event.target.value;
                          setDraft((current) => ({ ...dates, ...current, [key]: value }));
                          setRangeError("");
                        }}
                        className="analytics-date-input" />
                    </label>
                  ))}
                </div>
                <p id="analytics-range-hint" className="analytics-muted text-xs">Dates are inclusive in IST. Maximum 31 days.</p>
                {rangeError && <p role="alert" className="text-xs text-rose-600">{rangeError}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" className="analytics-action" onClick={() => { onApply(undefined); setOpen(false); }}>Reset range</button>
                  <button type="submit" className="analytics-action analytics-action-primary">Apply range</button>
                </div>
              </form>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
    </Popover.Root>
  );
}

function Metrics({ totals, sample }) {
  return (
    <div className="analytics-kpis">
      {metrics.map(({ title, Icon, tone, value, detail }) => (
        <Card key={title} className="analytics-panel analytics-kpi">
          <CardContent className="analytics-panel-body">
            <div className="analytics-kpi-top">
              <h2>{title}{sample && <span className="analytics-sample-inline">Sample data</span>}</h2>
              <span className={`analytics-kpi-icon analytics-tone-${tone}`}><Icon aria-hidden="true" size={16} /></span>
            </div>
            {totals ? <>
              <p className="analytics-kpi-value">{value(totals)}</p>
              <p className="analytics-kpi-detail">{detail(totals)}</p>
            </> : <>
              <div className="analytics-skeleton mt-2 h-7 w-24" />
              <div className="analytics-skeleton mt-4 h-3 w-3/4" />
            </>}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

const gatewayColumns = ["Gateway", "Requests", "Successful", "Failed or reversed", "Unresolved", "Success rate", "Successful volume"];

function GatewayPerformance({ gateways, sample }) {
  return (
    <Card className="analytics-panel">
      <CardContent className="analytics-panel-body">
        <div className="analytics-gateway-heading">
          <h2 id="analytics-gateway-heading" className="analytics-section-title">
            Payment gateway performance{sample && <span className="analytics-sample-inline">Sample data</span>}
          </h2>
          {gateways?.length > 0 && (
            <span>{count.format(gateways.length)} {gateways.length === 1 ? "gateway" : "gateways"}</span>
          )}
        </div>
        <p className="analytics-chart-caption">Add Money requests by gateway for the selected period.</p>
        {gateways?.length ? (
          <div className="analytics-table-scroll" role="region" tabIndex={0} aria-labelledby="analytics-gateway-heading">
            <table className="analytics-gateway-table" aria-labelledby="analytics-gateway-heading">
              <thead>
                <tr>{gatewayColumns.map((label) => <th key={label} scope="col">{label}</th>)}</tr>
              </thead>
              <tbody>
                {gateways.map(({ code, name, totals }) => (
                  <tr key={code}>
                    <th scope="row"><span className="analytics-gateway-name">
                      <span className="analytics-gateway-mark" aria-hidden="true">{name.slice(0, 1)}</span>{name}
                    </span></th>
                    <td>{count.format(totals.topUpRequests)}</td>
                    <td>{count.format(totals.successfulRequests)}</td>
                    <td>{count.format(totals.failedRequests + totals.reversedRequests)}</td>
                    <td>{count.format(totals.unresolvedRequests)}</td>
                    <td>{totals.successRate == null ? "—" : <span className="analytics-gateway-rate">{formatSuccessRate(totals.successRate)}</span>}</td>
                    <td>{formatInrPaise(totals.successfulVolumePaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="analytics-gateway-note">Success rate = successful requests ÷ all requests, including unresolved requests.</p>
          </div>
        ) : <p className="analytics-chart-caption">Gateway performance is unavailable for this response.</p>}
      </CardContent>
    </Card>
  );
}

export default function Analytics() {
  const [applied, setApplied] = useState(undefined);
  const [preview, setPreview] = useState(null);
  const { data, loading, failed, stale, at, retry } = useAdminMetric(
    "analytics-summary", fetchAnalyticsSummary, refreshInterval, { params: applied },
  );
  const sample = preview !== null;
  const figures = sample ? preview.figures : data;

  function toggleSample() {
    if (!preview) {
      setPreview({ figures: buildAnalyticsSample(), liveWindow: data?.window });
      return;
    }
    // The server's default range can advance at IST midnight while preview is open.
    const previous = preview.liveWindow;
    if (!applied && previous &&
      (data?.window.startDate !== previous.startDate || data?.window.endDate !== previous.endDate)) {
      setApplied({ startDate: previous.startDate, endDate: previous.endDate });
    }
    setPreview(null);
  }

  return (
    <section className="analytics-page" aria-labelledby="analytics-heading">
      <header className="analytics-page-heading">
        <div>
          <h1 id="analytics-heading">Analytics</h1>
          <p>Add Money performance</p>
        </div>
        {SHOW_ANALYTICS_SAMPLE_DATA && (
          <div className="flex flex-wrap items-center gap-2">
            {sample && <span role="status" className="analytics-sample-inline">Sample data</span>}
            <button type="button" className="analytics-sample-toggle" onClick={toggleSample}>
              {sample ? "Back to live data" : "Show sample data"}
            </button>
          </div>
        )}
      </header>

      <div className="analytics-filters">
        {sample ? (
          <div className="analytics-filter">
            <CalendarDays aria-hidden="true" size={15} />
            <span>Date range</span>
            <strong>{formatAnalyticsPeriod(figures.window)}</strong>
          </div>
        ) : <DateRange window={data?.window} applied={applied} onApply={setApplied} />}
        <div className="analytics-filter"><span>Service</span><strong>Add Money</strong></div>
        <span className="analytics-timezone">{figures?.window.timezone ?? "Asia/Kolkata"} (IST)</span>
      </div>

      {!sample && failed && (
        <div role="status" className="analytics-notice">
          {data ? "Refresh failed. Showing the last successful values for this range." :
            (applied ? "Analytics unavailable for the selected date range." : "Analytics unavailable. Could not load the Add Money summary.")}
          <button type="button" onClick={retry} className="ml-2 font-semibold underline" aria-label="Retry analytics">Retry</button>
        </div>
      )}

      {!sample && loading && !data && <div aria-busy="true" aria-label="Loading Analytics" className="analytics-content">
        <Metrics />
        <AnalyticsChartsSkeleton />
      </div>}

      {figures && (
        <div className="analytics-content">
          <Metrics totals={figures.totals} sample={sample} />
          <AnalyticsCharts daily={figures.daily} sample={sample} />
          <GatewayPerformance gateways={figures.gatewayPerformance} sample={sample} />
          {!sample && <MetricFreshness at={at} stale={stale} />}
        </div>
      )}
    </section>
  );
}
