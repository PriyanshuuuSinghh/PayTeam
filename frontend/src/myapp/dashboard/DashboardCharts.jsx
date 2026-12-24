import { memo, useId, useState } from "react";
import { History } from "lucide-react";
import { formatMoney } from "../../components/workspace/format.js";

const spendingCategories = [
  { label: "Payouts", color: "#0668f5", sourceIndex: 0 },
  { label: "BBPS", color: "#22c8ef", sourceIndex: 2 },
  { label: "Verification fees", color: "#6d54d7", sourceIndex: 1 },
];
const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});
const formatAmount = (value) => formatMoney(value) ?? "—";

function TrendChartView({ series, reduced }) {
  const fillId = `ptg-area-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [selected, setSelected] = useState(null);
  const hasData =
    Array.isArray(series) &&
    series.length >= 2 &&
    series.every(
      (item) =>
        typeof item.label === "string" &&
        Number.isFinite(item.amount) &&
        item.amount >= 0,
    );
  const width = 600,
    height = 150;
  const peak = hasData
    ? Math.max(1, ...series.map((item) => item.amount)) * 1.12
    : 1;
  const magnitude = 10 ** Math.floor(Math.log10(peak / 3));
  const step = Math.ceil(peak / 3 / magnitude) * magnitude;
  const ceiling = hasData ? step * 3 : 1;
  const points = hasData
    ? series.map((item, index) => [
        ((index + 0.5) * width) / series.length,
        height - (item.amount / ceiling) * height,
      ])
    : [];
  const barWidth = hasData ? (width / series.length) * 0.52 : 0;
  const active = hasData && selected !== null ? points[selected] : null;
  const ticks = [1, 2 / 3, 1 / 3, 0];
  const compact = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    notation: "compact",
    maximumFractionDigits: 1,
  });
  return (
    <figure className="ptg-trend" aria-label="Transaction amounts over time">
      <div className="ptg-chart-axis" aria-hidden="true">
        {ticks.map((tick, i) => (
          <span key={i}>{hasData ? compact.format(ceiling * tick) : "—"}</span>
        ))}
      </div>
      <div className="ptg-chart-body">
        <div className="ptg-chart-plot" onMouseLeave={() => setSelected(null)}>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#b4eaff" />
                <stop offset=".19" stopColor="#59c0f4" />
                <stop offset=".5" stopColor="#2388ed" />
                <stop offset="1" stopColor="#1558d1" />
              </linearGradient>
            </defs>
            {ticks.map((_, index) => (
              <line
                key={index}
                x1="0"
                x2={width}
                y1={(height * index) / 3}
                y2={(height * index) / 3}
                className="ptg-grid-line"
              />
            ))}
            {hasData && (
              <g className={reduced ? "" : "ptg-line-reveal"}>
                {points.map(([x, y], index) => (
                  <rect className="ptg-activity-bar" key={series[index].label} x={x - barWidth / 2} y={y}
                    width={barWidth} height={height - y}
                    rx={Math.min(5, (height - y) / 2)}
                    fill={selected === index ? "#0879f9" : `url(#${fillId})`} />
                ))}
              </g>
            )}
            {active && (
              <>
                <line
                  x1={active[0]}
                  x2={active[0]}
                  y1={active[1]}
                  y2={height}
                  stroke="#1475ed"
                  strokeDasharray="3 3"
                />
                <circle
                  cx={active[0]}
                  cy={active[1]}
                  r="4"
                  fill="#0879f9"
                  stroke="white"
                  strokeWidth="1.4"
                />
              </>
            )}
          </svg>
          {hasData ? (
            <>
              <div className="ptg-chart-zones">
                {series.map((item, index) => (
                  <button
                    key={index}
                    type="button"
                    aria-label={`${item.label}: ${money.format(item.amount)}`}
                    onFocus={() => setSelected(index)}
                    onBlur={() => setSelected(null)}
                    onMouseEnter={() => setSelected(index)}
                    onClick={() => setSelected(index)}
                  />
                ))}
              </div>
              {active && (
                <span
                  className="ptg-chart-tooltip"
                  style={{
                    "--ptg-point": `${((selected + 0.5) / series.length) * 100}%`,
                  }}
                >
                  {money.format(series[selected].amount)}
                </span>
              )}
            </>
          ) : (
            <div className="ptg-chart-empty">
              <History aria-hidden="true" />
              <strong>Transaction data unavailable</strong>
              <span>Confirmed transaction data could not be loaded.</span>
            </div>
          )}
        </div>
        <div className="ptg-chart-months" aria-hidden="true">
          {hasData ? (
            series.map((item, index) => <span key={index}>{item.label}</span>)
          ) : (
            <span>Transaction history</span>
          )}
        </div>
      </div>
    </figure>
  );
}

function MonthSummaryView({ categories, total, reduced }) {
  const maskId = `ptg-ring-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [active, setActive] = useState(null);
  const hasTotals =
    Array.isArray(categories) &&
    categories.length === spendingCategories.length &&
    categories.every((value) => Number.isFinite(value) && value >= 0);
  // API order stays payouts / verification / BBPS; the approved legend
  // displays BBPS before verification without changing any financial values.
  const displayed = hasTotals ? spendingCategories.map(({ sourceIndex }) => categories[sourceIndex]) : [];
  const sum = hasTotals ? displayed.reduce((a, b) => a + b, 0) : 0;
  const hasData = hasTotals && sum > 0;
  const shares = hasTotals
    ? displayed.map((value) => (sum > 0 ? (value / sum) * 100 : 0))
    : [];
  return (
    <>
      <div
        className="ptg-donut"
        role="img"
        aria-label={
          hasTotals
            ? `Monthly spending ${formatAmount(total)}`
            : "Monthly spending data unavailable"
        }
      >
        <svg viewBox="0 0 200 200" aria-hidden="true">
          <defs>
            <mask id={maskId}>
              <circle
                className={hasData && !reduced ? "ptg-donut-reveal" : ""}
                cx="100"
                cy="100"
                r="82"
                fill="none"
                stroke="white"
                strokeWidth="31"
                pathLength="100"
                strokeDasharray="100 0"
                transform="rotate(-90 100 100)"
              />
            </mask>
            {spendingCategories.map(({ color }, index) => (
              <linearGradient
                key={index}
                id={`${maskId}-${index}`}
                x1="0"
                y1="0"
                x2="1"
                y2="1"
              >
                <stop stopColor={color} />
                <stop offset="1" stopColor={color} stopOpacity=".8" />
              </linearGradient>
            ))}
          </defs>
          <circle
            cx="100"
            cy="100"
            r="82"
            fill="none"
            stroke="var(--ptg-track)"
            strokeWidth="29"
          />
          {hasData && (
            <g mask={`url(#${maskId})`} transform="rotate(-90 100 100)">
              {shares.map((share, index) => (
                <circle
                  key={index}
                  cx="100"
                  cy="100"
                  r="82"
                  fill="none"
                  stroke={`url(#${maskId}-${index})`}
                  strokeWidth="29"
                  pathLength="100"
                  strokeDasharray={`${Math.max(0, share - 0.35)} 100`}
                  strokeDashoffset={
                    -shares.slice(0, index).reduce((a, b) => a + b, 0)
                  }
                  className="ptg-donut-segment"
                  opacity={active === null || active === index ? 1 : 0.35}
                />
              ))}
            </g>
          )}
          <circle
            cx="100"
            cy="100"
            r="97"
            fill="none"
            stroke="rgba(255,255,255,.85)"
            strokeWidth="1.2"
          />
          <circle
            cx="100"
            cy="100"
            r="67"
            fill="none"
            stroke="rgba(255,255,255,.72)"
            strokeWidth="1.2"
          />
        </svg>
        <div className="ptg-donut-center">
          <strong>
            {active !== null && hasData
              ? money.format(displayed[active])
              : formatAmount(total)}
          </strong>
          <span>
            {active !== null && hasData
              ? spendingCategories[active].label
              : "Total Spent"}
          </span>
        </div>
      </div>
      <div className="ptg-category-list">
        {spendingCategories.map(({ label, color }, index) => {
          const row = (
            <>
              <i aria-hidden="true" style={{ "--ptg-category": color }} />
              <span>{label}</span>
              <strong>
                {hasTotals ? money.format(displayed[index]) : "—"}
              </strong>
            </>
          );
          return hasData ? (
            <button
              type="button"
              key={label}
              aria-pressed={active === index}
              onClick={() => setActive(active === index ? null : index)}
            >
              {row}
            </button>
          ) : (
            <div key={label}>{row}</div>
          );
        })}
      </div>
    </>
  );
}

export const TrendChart = memo(TrendChartView);
export const MonthSummary = memo(MonthSummaryView);
