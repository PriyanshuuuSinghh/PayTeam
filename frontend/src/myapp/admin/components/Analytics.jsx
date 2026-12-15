import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  Clock3,
  IndianRupee,
  Percent,
} from "lucide-react";
import { Popover } from "@base-ui/react/popover";
import { Card, CardContent } from "../../../components/ui/card";
import { count } from "../../../components/workspace/format";
import { useAdminMetric } from "../hooks/useAdminMetric";
import { useKycReviewDay } from "../hooks/useKycReviewDay";
import { fetchAnalyticsSummary } from "../services/adminApi";
import { AnalyticsCharts, AnalyticsChartsSkeleton } from "./AnalyticsCharts";
import { AnalyticsUnresolved } from "./AnalyticsUnresolved";
import { formatInrPaise, volumeDelta } from "./analyticsChartModel";
import {
  analyticsRangeError,
  analyticsToday,
  formatAnalyticsPeriod,
  formatAnalyticsTime,
  formatToday,
  readAnalyticsRange,
} from "./analyticsDateRange";
import { buildAnalyticsSample } from "./analyticsSample";
import "./analytics.css";

const formatSuccessRate = (rate) =>
  rate == null ? "—" : `${rate.toFixed(1)}%`;
const metrics = [
  {
    title: "Successful volume",
    Icon: IndianRupee,
    tone: "teal",
    value: (t) => formatInrPaise(t.successfulVolumePaise),
    detail: () => "Top-up principal on successful requests",
    volume: true,
  },
  {
    title: "Top-up requests",
    Icon: ArrowUpRight,
    tone: "blue",
    value: (t) => count.format(t.topUpRequests),
    detail: (_t, today) =>
      today ? "Created today" : "Created in the selected period",
  },
  {
    title: "Success rate",
    Icon: Percent,
    tone: "teal",
    value: (t) => formatSuccessRate(t.successRate),
    detail: (t) =>
      `${count.format(t.successfulRequests)} successful of ${count.format(t.topUpRequests)} requests`,
  },
  {
    title: "Unresolved requests",
    Icon: Clock3,
    tone: "amber",
    value: (t) => count.format(t.unresolvedRequests),
    unresolved: true,
  },
];

function DateRange({ today, applied, onApply }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [rangeError, setRangeError] = useState("");
  const dates = draft ?? applied ?? { startDate: today, endDate: today };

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
        <ChevronDown aria-hidden="true" size={14} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="z-50"
        >
          <Popover.Popup className="analytics-range-popup">
            <Popover.Title className="text-sm font-semibold">
              Date range
            </Popover.Title>
            <form
              noValidate
              onSubmit={applyRange}
              aria-label="Analytics date range"
              className="mt-3 space-y-3"
            >
              <div className="grid grid-cols-2 gap-2">
                {[
                  ["startDate", "Start date"],
                  ["endDate", "End date"],
                ].map(([key, label]) => (
                  <label
                    key={key}
                    className="grid min-w-0 gap-1 text-xs font-semibold"
                  >
                    {label}
                    <input
                      type="date"
                      name={key}
                      value={dates[key]}
                      max={analyticsToday()}
                      aria-describedby="analytics-range-hint"
                      onChange={(event) => {
                        const value = event.target.value;
                        setDraft((current) => ({
                          ...dates,
                          ...current,
                          [key]: value,
                        }));
                        setRangeError("");
                      }}
                      className="analytics-date-input"
                    />
                  </label>
                ))}
              </div>
              <p id="analytics-range-hint" className="analytics-muted text-xs">
                Dates are inclusive in IST. Maximum 31 days.
              </p>
              {rangeError && (
                <p role="alert" className="text-xs text-rose-600">
                  {rangeError}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="analytics-action"
                  onClick={() => {
                    onApply(undefined);
                    setOpen(false);
                  }}
                >
                  Reset range
                </button>
                <button
                  type="submit"
                  className="analytics-action analytics-action-primary"
                >
                  Apply range
                </button>
              </div>
            </form>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function VolumeComparison({ figures }) {
  const previous = figures.comparison;
  const delta = volumeDelta(
    figures.totals.successfulVolumePaise,
    previous?.yesterdaySuccessfulVolumePaise,
  );
  return (
    <p
      className={`analytics-volume-delta analytics-delta-${delta.tone}`}
      tabIndex={0}
      aria-describedby="analytics-delta-basis"
    >
      {delta.text}
      {delta.comparable &&
        ` vs requests created by ${formatAnalyticsTime(previous.yesterdayCutoff)} IST yesterday`}
      <span
        id="analytics-delta-basis"
        role="tooltip"
        className="analytics-delta-tooltip"
      >
        Both groups use the latest request status. Yesterday’s group includes
        requests created before the same IST cutoff as today.
      </span>
    </p>
  );
}

function oldestLabel(figures) {
  if (!figures.totals.unresolvedRequests) return "No unresolved requests";
  const elapsed =
    Date.parse(figures.asOf) - Date.parse(figures.oldestUnresolvedAt);
  if (!Number.isFinite(elapsed) || elapsed < 0) return "Oldest age unavailable";
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "Oldest less than 1 min";
  const hours = Math.floor(minutes / 60);
  if (!hours) return `Oldest ${minutes} min`;
  const days = Math.floor(hours / 24);
  return days
    ? `Oldest ${days}d ${hours % 24}h`
    : `Oldest ${hours}h ${minutes % 60}m`;
}

function Metrics({ figures, today, sample }) {
  const totals = figures?.totals;
  return (
    <div className="analytics-kpis">
      {metrics.map(
        ({ title, Icon, tone, value, detail, volume, unresolved }) => (
          <Card key={title} className="analytics-panel analytics-kpi">
            <CardContent className="analytics-panel-body">
              <div className="analytics-kpi-top">
                <h2>{title}</h2>
                <span className={`analytics-kpi-icon analytics-tone-${tone}`}>
                  <Icon aria-hidden="true" size={16} />
                </span>
              </div>
              {totals ? (
                <>
                  <p
                    className={`analytics-kpi-value${volume ? " analytics-kpi-volume" : ""}`}
                  >
                    {value(totals)}
                  </p>
                  {volume && today && <VolumeComparison figures={figures} />}
                  <p className="analytics-kpi-detail">
                    {unresolved ? oldestLabel(figures) : detail(totals, today)}
                  </p>
                  {unresolved && (
                    <AnalyticsUnresolved figures={figures} sample={sample} />
                  )}
                </>
              ) : (
                <>
                  <div className="analytics-skeleton mt-2 h-7 w-24" />
                  <div className="analytics-skeleton mt-4 h-3 w-3/4" />
                </>
              )}
            </CardContent>
          </Card>
        ),
      )}
    </div>
  );
}

const gatewayColumns = [
  "Gateway",
  "Requests",
  "Successful",
  "Failed or reversed",
  "Unresolved",
  "Success rate",
  "Successful volume",
];

function GatewayPerformance({ gateways }) {
  return (
    <Card className="analytics-panel">
      <CardContent className="analytics-panel-body">
        <h2 id="analytics-gateway-heading" className="analytics-section-title">
          Payment gateway performance
        </h2>
        <p className="analytics-chart-caption">
          Add Money requests for the selected period
        </p>
        {gateways?.length ? (
          <div
            className="analytics-table-scroll"
            role="region"
            tabIndex={0}
            aria-labelledby="analytics-gateway-heading"
          >
            <table
              className="analytics-gateway-table"
              aria-labelledby="analytics-gateway-heading"
            >
              <thead>
                <tr>
                  {gatewayColumns.map((label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {gateways.map(({ code, name, totals }) => (
                  <tr key={code}>
                    <th scope="row">
                      <span className="analytics-gateway-name">
                        <span
                          className="analytics-gateway-mark"
                          aria-hidden="true"
                        >
                          {name.slice(0, 1)}
                        </span>
                        {name}
                      </span>
                    </th>
                    <td>{count.format(totals.topUpRequests)}</td>
                    <td>{count.format(totals.successfulRequests)}</td>
                    <td>
                      {count.format(
                        totals.failedRequests + totals.reversedRequests,
                      )}
                    </td>
                    <td>{count.format(totals.unresolvedRequests)}</td>
                    <td>
                      {totals.successRate == null ? (
                        "—"
                      ) : (
                        <span className="analytics-gateway-rate">
                          {formatSuccessRate(totals.successRate)}
                        </span>
                      )}
                    </td>
                    <td>{formatInrPaise(totals.successfulVolumePaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="analytics-gateway-note">
              Success rate = successful requests ÷ all requests, including
              unresolved requests.
            </p>
          </div>
        ) : (
          <p className="analytics-chart-caption">
            Gateway performance is unavailable for this response.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

export default function Analytics() {
  const [search, setSearch] = useSearchParams();
  const [sample, setSample] = useState(false);
  const today = analyticsToday(new Date(useKycReviewDay()));
  const applied = readAnalyticsRange(search, today);
  const periodKey = applied ? `${applied.startDate}:${applied.endDate}` : today;
  const { data, loading, failed, stale, retry } = useAdminMetric(
    applied ? "analytics-summary" : `analytics-summary-today-${today}`,
    fetchAnalyticsSummary,
    {
      params: applied ? { period: "custom", ...applied } : { period: "today" },
    },
  );
  const figures = sample ? buildAnalyticsSample(applied, today) : data;

  function setApplied(range) {
    const next = new URLSearchParams(search);
    for (const field of ["startDate", "endDate"]) {
      if (range) next.set(field, range[field]);
      else next.delete(field);
    }
    setSearch(next);
  }

  return (
    <section className="analytics-page" aria-labelledby="analytics-heading">
      <header className="analytics-page-heading">
        <div>
          <h1 id="analytics-heading">Analytics</h1>
          <p>Add Money performance</p>
        </div>
        <div className="analytics-heading-controls">
          <div className="analytics-filters">
            <span className="analytics-filter analytics-period">
              <CalendarDays aria-hidden="true" size={15} />
              {applied
                ? `${formatAnalyticsPeriod(applied)} · IST`
                : formatToday(figures?.window.startDate ?? today)}
            </span>
            <DateRange today={today} applied={applied} onApply={setApplied} />
            <button
              type="button"
              className="analytics-sample-toggle"
              aria-pressed={sample}
              onClick={() => setSample((value) => !value)}
            >
              Sample data
            </button>
          </div>
          <p className="analytics-as-of" role="status">
            {sample && "Sample preview · "}
            {!sample && stale && "Stale · "}
            {figures?.asOf && (
              <>
                As of{" "}
                <time dateTime={figures.asOf}>
                  {formatAnalyticsTime(figures.asOf)} IST
                </time>
              </>
            )}
          </p>
        </div>
      </header>

      {!sample && failed && (
        <div role="status" className="analytics-notice">
          {data
            ? "Refresh failed. Showing the last successful values for this range."
            : applied
              ? "Analytics unavailable for the selected date range."
              : "Analytics unavailable. Could not load the Add Money summary."}
          <button
            type="button"
            onClick={retry}
            className="ml-2 font-semibold underline"
            aria-label="Retry analytics"
          >
            Retry
          </button>
        </div>
      )}

      {!sample && loading && !data && (
        <div
          aria-busy="true"
          aria-label="Loading Analytics"
          className="analytics-content"
        >
          <Metrics />
          <AnalyticsChartsSkeleton />
        </div>
      )}

      {figures && (
        <div className="analytics-content" key={`${periodKey}:${sample}`}>
          <Metrics figures={figures} today={!applied} sample={sample} />
          <AnalyticsCharts
            daily={figures.daily}
            hourly={figures.hourly}
            totals={figures.totals}
          />
          <GatewayPerformance gateways={figures.gatewayPerformance} />
        </div>
      )}
    </section>
  );
}
