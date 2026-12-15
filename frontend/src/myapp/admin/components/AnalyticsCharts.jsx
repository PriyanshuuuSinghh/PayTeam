import { Card, CardContent } from "../../../components/ui/card";
import { count } from "../../../components/workspace/format";
import {
  buildVolumeBars,
  chartTickIndices,
  formatDayLabel,
  formatInrPaise,
  maxVolumePaise,
} from "./analyticsChartModel";

const width = 600;
const height = 150;
const scaleSteps = [4n, 3n, 2n, 1n, 0n];
const outcomes = [
  ["Successful", "successfulRequests", "success"],
  ["Failed", "failedRequests", "failed"],
  ["Reversed", "reversedRequests", "reversed"],
  ["Unresolved", "unresolvedRequests", "unresolved"],
];

function ChartFrame({ title, subtitle, children }) {
  return (
    <Card className="analytics-panel">
      <CardContent className="analytics-panel-body">
        <h2 className="analytics-section-title">{title}</h2>
        <p className="analytics-chart-caption">{subtitle}</p>
        {children}
      </CardContent>
    </Card>
  );
}

function chartCeiling(maximum) {
  if (!maximum) return 4n;
  const power = 10n ** BigInt(String(maximum).length - 1);
  const limit = [1n, 2n, 3n, 4n, 5n, 6n, 8n, 10n]
    .map((step) => step * power)
    .find((step) => step >= maximum);
  return ((limit + 3n) / 4n) * 4n;
}

function bucketLabel(bucket) {
  return bucket.hour === undefined
    ? formatDayLabel(bucket.date)
    : `${String(bucket.hour).padStart(2, "0")}:00`;
}

function VolumePanel({ series, hourly }) {
  const maximum = maxVolumePaise(series);
  const ceiling = chartCeiling(maximum);
  const { bars, baseline, plotHeight } = buildVolumeBars(series, {
    width,
    height,
    top: 7,
    bottom: 7,
    ceiling,
  });
  const compact = chartTickIndices(series.length);
  const ticks = series.length <= 8 ? series.map((_, index) => index) : compact;
  return (
    <ChartFrame
      title="Successful top-up volume"
      subtitle={hourly ? "By request hour · IST" : "By request date · IST"}
    >
      <div className="analytics-chart-plot">
        <div className="analytics-chart-scale" aria-hidden="true">
          {scaleSteps.map((step) => (
            <span key={String(step)}>
              {maximum || !step ? formatInrPaise((ceiling * step) / 4n) : " "}
            </span>
          ))}
        </div>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="analytics-chart-graphic"
          role="img"
          aria-label={
            hourly
              ? "Hourly successful top-up volume in IST"
              : "Daily successful top-up volume in IST"
          }
        >
          {scaleSteps.map((step) => {
            const y = baseline - (Number(step) / 4) * plotHeight;
            return (
              <line
                key={String(step)}
                x1="0"
                x2={width}
                y1={y}
                y2={y}
                className="analytics-gridline"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
          {bars.map((bar, index) => (
            <rect
              key={bucketLabel(series[index])}
              {...bar}
              className="analytics-volume-bar"
            >
              <title>{`${bucketLabel(series[index])} · ${formatInrPaise(series[index].successfulVolumePaise)}`}</title>
            </rect>
          ))}
        </svg>
        <div className="analytics-chart-dates" aria-hidden="true">
          {ticks.map((index) => (
            <span
              key={bucketLabel(series[index])}
              data-compact-hidden={!compact.includes(index)}
              style={{
                left: `${((bars[index].x + bars[index].width / 2) / width) * 100}%`,
              }}
            >
              {bucketLabel(series[index])}
            </span>
          ))}
        </div>
      </div>
      <details className="analytics-chart-details">
        <summary>View volume values</summary>
        <table
          className="analytics-gateway-table"
          aria-label="Successful top-up volume values"
        >
          <thead>
            <tr>
              <th scope="col">
                {hourly ? "Request hour (IST)" : "Request date (IST)"}
              </th>
              <th scope="col">Successful volume</th>
            </tr>
          </thead>
          <tbody>
            {series.map((bucket) => (
              <tr key={bucketLabel(bucket)}>
                <th scope="row">{bucketLabel(bucket)}</th>
                <td>{formatInrPaise(bucket.successfulVolumePaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </ChartFrame>
  );
}

function OutcomesPanel({ totals, today }) {
  return (
    <ChartFrame
      title="Top-up outcomes"
      subtitle={`Latest status of requests created ${today ? "today" : "in the selected period"}`}
    >
      <dl className="analytics-outcomes">
        {outcomes.map(([label, key, tone]) => (
          <div key={key}>
            <dt>
              <span
                className={`analytics-outcome-dot analytics-outcome-${tone}`}
                aria-hidden="true"
              />
              {label}
            </dt>
            <dd>{count.format(totals[key])}</dd>
          </div>
        ))}
      </dl>
      <p className="analytics-outcomes-total">
        {count.format(totals.topUpRequests)} total requests
      </p>
    </ChartFrame>
  );
}

export function AnalyticsCharts({ daily, hourly, totals }) {
  const firstActiveHour =
    hourly?.findIndex((bucket) => bucket.requestCount > 0) ?? -1;
  const series = hourly?.slice(Math.max(0, firstActiveHour)) ?? daily;
  if (!series?.length) return null;
  return (
    <div className="analytics-charts">
      <VolumePanel series={series} hourly={Boolean(hourly)} />
      <OutcomesPanel totals={totals} today={Boolean(hourly)} />
    </div>
  );
}

export function AnalyticsChartsSkeleton() {
  return (
    <div className="analytics-charts">
      {[1, 2].map((key) => (
        <Card key={key} className="analytics-panel">
          <CardContent className="analytics-panel-body">
            <div className="analytics-skeleton h-5 w-40" />
            <div className="analytics-skeleton mt-2 h-3 w-48" />
            <div className="analytics-skeleton mt-3 h-40 w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
