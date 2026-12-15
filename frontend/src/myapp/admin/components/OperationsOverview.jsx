import { useId, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Check,
  CircleCheck,
  Clock3,
  Cloud,
  Info,
  List,
} from "lucide-react";
import { Link } from "react-router-dom";
import { count, metricState } from "../../../components/workspace/format";
import { useAdminMetric } from "../hooks/useAdminMetric";
import { useKycReviewDay } from "../hooks/useKycReviewDay";
import {
  fetchAnalyticsSummary,
  fetchBusinessPerformance,
  fetchPlatformHealth,
} from "../services/adminApi";
import { getKycQueueSummary } from "../services/adminKycApi";
import { formatInrPaise } from "./analyticsChartModel";
import { analyticsToday } from "./analyticsDateRange";
import { MetricFreshness } from "./MetricFreshness";
import "./operationsOverview.css";

const number = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const loadPerformance = (signal, filter) =>
  fetchBusinessPerformance(filter, signal);
const sampleLatency = {
  p95Ms: 248,
  windowMinutes: 360,
  history: [
    229, 241, 247, 240, 249, 251, 240, 237, 247, 253, 243, 242, 250, 256, 265,
    261, 253, 249, 254, 260, 258, 253, 249, 244, 251, 258, 274, 280, 269, 258,
    255, 249, 250, 245, 240, 236,
  ],
};
const sampleServices = [
  { success: "98.1%", volume: "₹42.76 Cr" },
  { success: "97.4%", volume: "₹18.92 Cr" },
  { success: "97.7%", volume: "₹80.68 Cr" },
];
const sampleQueues = [
  { count: 12, oldest: "48 min" },
  { count: 3, oldest: "26 min" },
  { count: 38, oldest: "6 h" },
];

function HeroMetric({
  title,
  icon: Icon,
  variant,
  value,
  detail,
  description,
  comparison,
  freshness,
}) {
  const tooltipId = useId();
  return (
    <article className="ops-panel ops-hero">
      <span className={`ops-icon ops-icon--${variant}`}>
        <Icon aria-hidden="true" size={23} />
      </span>
      <div>
        <h2>{title}</h2>
        <p className="ops-value">{value}</p>
        <p
          className={`ops-caption${comparison ? ` ops-change ops-change--${variant}` : ""}`}
        >
          {detail}
        </p>
        {freshness && <MetricFreshness {...freshness} />}
      </div>
      <div className="ops-info">
        <button
          type="button"
          aria-label={`About ${title}`}
          aria-describedby={tooltipId}
        >
          <Info aria-hidden="true" size={15} />
        </button>
        <span id={tooltipId} role="tooltip">
          {description}
        </span>
      </div>
    </article>
  );
}

function LatencyTrend({ history, sample }) {
  const values = history.filter(Number.isFinite);
  if (!values.length)
    return (
      <p className="ops-empty-trend">
        No completed minutes with API requests yet.
      </p>
    );

  const highest = Math.max(...values);
  const lowest = Math.min(...values);
  const tickCount = sample ? 7 : 5;
  const step = sample
    ? 50
    : Math.max(1, Math.ceil((highest - lowest) / (tickCount - 2)));
  const min = sample ? 100 : Math.max(0, Math.floor(lowest / step) * step);
  const max = min + (tickCount - 1) * step;
  const baseline = 123;
  const x = (index) => 52 + (index * 342) / Math.max(1, history.length - 1);
  const y = (value) => baseline - ((value - min) * 106) / (max - min);
  const ticks = Array.from(
    { length: tickCount },
    (_, index) => max - index * step,
  );
  const labels = sample
    ? ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00"].map(
        (label, index) => [label, index * 6],
      )
    : history.length === 1
      ? [["Last completed minute", 0]]
      : [
          [`${history.length} min ago`, 0],
          ["Last completed minute", history.length - 1],
        ];

  return (
    <figure className="ops-chart">
      <svg
        viewBox="0 0 400 148"
        role="img"
        aria-label={
          sample
            ? "Illustrative six-hour p95 API latency trend"
            : "Observed p95 API latency by completed minute, with gaps for missing samples"
        }
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1="52"
              x2="394"
              y1={y(tick)}
              y2={y(tick)}
              className="ops-gridline"
            />
            <text x="45" y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {number.format(tick)} ms
            </text>
          </g>
        ))}
        {history.map((value, index) => {
          if (!Number.isFinite(value)) return null;
          const previous = history[index - 1];
          if (!Number.isFinite(previous)) {
            return (
              <circle
                key={index}
                cx={x(index)}
                cy={y(value)}
                r="2"
                className="ops-line-dot"
              />
            );
          }
          return (
            <g key={index}>
              <polygon
                points={`${x(index - 1)},${baseline} ${x(index - 1)},${y(previous)} ${x(index)},${y(value)} ${x(index)},${baseline}`}
                className="ops-chart-fill"
              />
              <line
                x1={x(index - 1)}
                x2={x(index)}
                y1={y(previous)}
                y2={y(value)}
                className="ops-chart-line"
              />
            </g>
          );
        })}
        {labels.map(([label, index]) => (
          <text
            key={label}
            x={x(index)}
            y="142"
            textAnchor={index === 0 ? "start" : !sample ? "end" : "middle"}
          >
            {label}
          </text>
        ))}
      </svg>
      <figcaption>p95 latency{sample ? "" : " by completed minute"}</figcaption>
    </figure>
  );
}

function MetricErrors({ metrics }) {
  const failures = metrics.filter(([, result]) => result.failed);
  if (!failures.length) return null;
  return (
    <ul className="ops-notices" aria-label="Dashboard data errors">
      {failures.map(([name, result]) => (
        <li key={name}>
          <span role="status">
            {name} could not refresh.
            {result.data ? " Showing the last successful response." : ""}
          </span>{" "}
          <button type="button" className="ops-link" onClick={result.retry}>
            Retry <span className="sr-only">{name}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function OperationsOverview() {
  const [sample, setSample] = useState(false);
  const dayStart = useKycReviewDay();
  const today = analyticsToday(new Date(dayStart));
  const dayFilter = { startDate: today, endDate: today };

  const analytics = useAdminMetric("analytics-summary", fetchAnalyticsSummary, {
    params: dayFilter,
  });
  const performance = useAdminMetric("performance", loadPerformance, {
    params: { period: "custom", ...dayFilter },
  });
  const health = useAdminMetric("platform-health", fetchPlatformHealth);
  const queue = useAdminMetric("kyc-queue", getKycQueueSummary);

  const totals = analytics.data?.totals;
  const rate =
    totals?.topUpRequests > 0
      ? `${number.format((totals.successfulRequests / totals.topUpRequests) * 100)}%`
      : totals
        ? "No requests"
        : metricState(analytics);
  const volume = totals
    ? formatInrPaise(totals.successfulVolumePaise)
    : metricState(analytics);
  const latency = sample ? sampleLatency : health.data?.apiLatency;
  const healthWindow = sample
    ? "Last 6 hours"
    : latency
      ? `Last ${latency.windowMinutes} min`
      : null;
  const latencyValue =
    latency?.p95Ms == null
      ? latency
        ? "No samples"
        : metricState(health)
      : `${number.format(latency.p95Ms)} ms`;
  const errorRate = sample
    ? "0.18%"
    : latency?.sampleCount > 0 && Number.isInteger(latency.errorCount)
      ? `${number.format((latency.errorCount / latency.sampleCount) * 100)}%`
      : latency?.sampleCount === 0
        ? "No samples"
        : metricState(health);

  const business = [
    [
      sample ? "Total transactions (today)" : "Add Money requests (today)",
      "28,76,432",
      "+4.9% vs. yesterday",
      totals ? count.format(totals.topUpRequests) : metricState(analytics),
      "Requests created today",
    ],
    [
      sample ? "Total payment value (today)" : "Add Money volume (today)",
      "₹142.36 Cr",
      "+6.2% vs. yesterday",
      volume,
      "Successful top-up principal",
    ],
    [
      "Active wallets",
      "1,28,04,719",
      "+1.4% vs. yesterday",
      "Unavailable",
      "No wallet activity feed",
    ],
    [
      "New users (today)",
      "1,42,630",
      "+3.1% vs. yesterday",
      performance.data
        ? count.format(performance.data.signups.current)
        : metricState(performance),
      "Customer signups",
      performance,
    ],
  ];

  return (
    <div className="payteam-admin-glass">
      <section className="ops-overview" aria-labelledby="ops-heading">
        <header className="ops-header">
          <div>
            <h1 id="ops-heading">Operations overview</h1>
            <p className="ops-caption">
              Latest confirmed payments, platform health and action queues for
              PayTeam.
            </p>
          </div>
          <div className="ops-controls">
            {sample && (
              <span className="ops-badge ops-badge--sample" role="status">
                Sample data
              </span>
            )}
            <button
              type="button"
              className="ops-control"
              onClick={() => setSample((current) => !current)}
            >
              {sample ? "Back to live data" : "Show sample data"}
            </button>
            <button
              type="button"
              className="ops-control"
              disabled={[analytics, performance, health, queue].some(
                (metric) => metric.fetching,
              )}
              onClick={() => {
                void Promise.all([
                  analytics.retry(),
                  performance.retry(),
                  health.retry(),
                  queue.retry(),
                ]);
              }}
            >
              Refresh data
            </button>
            <span className="ops-control" title="Asia/Kolkata">
              <CalendarDays aria-hidden="true" size={14} />
              Today · IST
            </span>
          </div>
        </header>

        <div className="ops-heroes">
          <HeroMetric
            title={sample ? "Payment success" : "Add Money success"}
            icon={Check}
            variant="mint"
            value={sample ? "97.6%" : rate}
            description={
              sample
                ? "Illustrative success rate across payment services."
                : "Successful Add Money requests divided by all Add Money requests created today in IST."
            }
            detail={
              sample
                ? "+0.8 pp vs. yesterday (96.8%)"
                : totals
                  ? `${count.format(totals.successfulRequests)} of ${count.format(totals.topUpRequests)} requests today`
                  : "Today · IST"
            }
            comparison={sample}
            freshness={sample ? null : analytics}
          />
          <HeroMetric
            title="API availability"
            icon={Cloud}
            variant="mint"
            value={sample ? "99.98%" : "Unavailable"}
            description="Availability requires uptime monitoring. HTTP 5xx rate measures observed requests only."
            detail={
              sample ? "+0.02 pp vs. yesterday (99.96%)" : "No uptime feed"
            }
            comparison={sample}
          />
          <HeroMetric
            title="Open items in queues"
            icon={List}
            variant="amber"
            value={sample ? "53" : "Unavailable"}
            description="Combined count for stale payment attempts, wallet reconciliation and KYC review."
            detail={
              sample
                ? "+7 vs. yesterday (46)"
                : "Only the KYC queue is measured"
            }
            comparison={sample}
          />
        </div>

        <dl className="ops-panel ops-strip ops-metrics">
          {business.map(
            ([title, sampleValue, comparison, liveValue, scope, freshness]) => (
              <div key={title}>
                <dt>{title}</dt>
                <dd>{sample ? sampleValue : liveValue}</dd>
                <dd
                  className={
                    sample
                      ? "ops-caption ops-change ops-change--mint"
                      : "ops-caption"
                  }
                >
                  {sample ? comparison : scope}
                </dd>
                {!sample && freshness?.at && (
                  <dd className="ops-caption">
                    <MetricFreshness {...freshness} />
                  </dd>
                )}
              </div>
            ),
          )}
        </dl>

        <div className="ops-split">
          <section
            className="ops-panel ops-content"
            aria-labelledby="ops-queues-heading"
          >
            <h2 id="ops-queues-heading">Needs attention</h2>
            <p className="ops-caption">
              Queues that require operational action.
            </p>
            <table className="ops-queues">
              <thead>
                <tr>
                  {["Queue", "Count", "Oldest item", "Action"].map((title) => (
                    <th key={title} scope="col">
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[
                  "Stale payment attempts",
                  "Wallet reconciliation",
                  "KYC review",
                ].map((label, index) => {
                  const isKyc = index === 2;
                  const queued = sample
                    ? sampleQueues[index].count
                    : isKyc
                      ? queue.data?.total
                      : undefined;
                  return (
                    <tr key={label}>
                      <th scope="row">
                        {queued > 0 && (
                          <AlertTriangle
                            className="ops-warning"
                            aria-hidden="true"
                            size={16}
                          />
                        )}
                        {label}
                      </th>
                      <td className={queued > 0 ? "ops-warning" : undefined}>
                        {queued == null
                          ? isKyc
                            ? metricState(queue)
                            : "Unavailable"
                          : count.format(queued)}
                      </td>
                      <td>
                        {sample ? sampleQueues[index].oldest : "Unavailable"}
                      </td>
                      <td>
                        {isKyc ? (
                          <Link
                            className="ops-link"
                            to="/admin/kyc"
                            aria-label="View queue: KYC review"
                          >
                            View queue{" "}
                            <ArrowRight aria-hidden="true" size={13} />
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!sample && <MetricFreshness {...queue} />}
          </section>

          <section
            className="ops-panel ops-content"
            aria-labelledby="ops-health-heading"
          >
            <h2 id="ops-health-heading">
              API health{" "}
              {healthWindow && (
                <span className="ops-caption">
                  ({healthWindow.toLowerCase()})
                </span>
              )}
            </h2>
            <dl className="ops-health-metrics">
              <div>
                <Clock3 aria-hidden="true" size={16} />
                <dt>p95 latency</dt>
                <dd>{latencyValue}</dd>
              </div>
              <div>
                <AlertTriangle aria-hidden="true" size={16} />
                <dt>{sample ? "Error rate" : "HTTP 5xx rate"}</dt>
                <dd>{errorRate}</dd>
              </div>
            </dl>
            {latency ? (
              <LatencyTrend history={latency.history} sample={sample} />
            ) : (
              <p className="ops-empty-trend">{metricState(health)}</p>
            )}
            {!sample && <p className="ops-caption">This API instance only.</p>}
            {!sample && <MetricFreshness {...health} />}
          </section>
        </div>

        <section
          className="ops-panel ops-strip ops-services"
          aria-labelledby="ops-services-heading"
        >
          <div className="ops-services-intro">
            <h2 id="ops-services-heading">Payment-service status</h2>
            <p className="ops-caption">
              Real-time status of key payment services.
            </p>
          </div>
          {["Add Money", "Bill Payments", "Transfers"].map((label, index) => (
            <div key={label} className="ops-service">
              <div className="ops-service-heading">
                {sample ? (
                  <CircleCheck
                    className="ops-positive"
                    aria-hidden="true"
                    size={16}
                  />
                ) : (
                  <Info aria-hidden="true" size={16} />
                )}
                <h3>
                  {index === 0 ? (
                    <Link
                      className="ops-link"
                      to="/admin/analytics"
                      aria-label="Add Money Analytics"
                    >
                      {label}
                    </Link>
                  ) : (
                    label
                  )}
                </h3>
                <span
                  className={
                    sample ? "ops-badge ops-badge--healthy" : "ops-caption"
                  }
                >
                  {sample ? "Healthy" : "No status feed"}
                </span>
              </div>
              {sample ? (
                <p className="ops-caption">
                  Success {sampleServices[index].success}{" "}
                  <span className="ops-service-volume">
                    {sampleServices[index].volume} today
                  </span>
                </p>
              ) : (
                index === 0 && (
                  <p className="ops-caption">
                    Success {rate}{" "}
                    <span className="ops-service-volume">{volume} today</span>
                  </p>
                )
              )}
            </div>
          ))}
        </section>

        {!sample && (
          <MetricErrors
            metrics={[
              ["Add Money", analytics],
              ["Customer signups", performance],
              ["API health", health],
              ["KYC queue", queue],
            ]}
          />
        )}
      </section>
    </div>
  );
}
