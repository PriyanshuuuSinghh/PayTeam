import React, { useId } from "react";
import { Card, CardContent } from "../../../components/ui/card";
import { count } from "../../../components/workspace/format";
import {
  buildOutcomeGeometry,
  buildVolumeGeometry,
  chartTickIndices,
  formatDayLabel,
  formatInrPaise,
  maxVolumePaise,
} from "./analyticsChartModel";

const WIDTH = 600;
const HEIGHT = 170;
const VOLUME_COLOR = "#008d7b";
const SUCCESS_COLOR = "#129483";
const FAILED_COLOR = "#df8076";
const UNRESOLVED_COLOR = "#e3b24e";
const compactInr = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 2 });

function ChartFrame({ title, subtitle, sample, children }) {
  return (
    <Card className="analytics-panel">
      <CardContent className="analytics-panel-body">
        <h2 className="analytics-section-title">{title}{sample && <span className="analytics-sample-inline">Sample data</span>}</h2>
        <p className="analytics-chart-caption">{subtitle}</p>
        {children}
      </CardContent>
    </Card>
  );
}

function Legend({ items }) {
  return (
    <ul className="analytics-chart-legend">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-sm" style={{ backgroundColor: item.color }} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

function AxisLabels({ daily, positions }) {
  const compact = chartTickIndices(daily.length);
  const indices = daily.length <= 7 ? daily.map((_, index) => index) : compact;
  return (
    <div className="analytics-chart-dates" aria-hidden="true">
      {indices.map((index) => {
        const position = positions[index] / WIDTH * 100;
        const alignment = position < 10 ? undefined : position > 90 ? "translateX(-100%)" : "translateX(-50%)";
        return <span key={daily[index].date} className="absolute whitespace-nowrap" data-compact-hidden={!compact.includes(index)}
          style={{ left: `${position}%`, transform: alignment }}>{formatDayLabel(daily[index].date)}</span>;
      })}
    </div>
  );
}

function GridLines({ baseline, plotHeight, intervals }) {
  return Array.from({ length: intervals + 1 }, (_, index) => {
    const y = baseline - index / intervals * plotHeight;
    return (
      <line
        key={index}
        x1="0"
        x2={WIDTH}
        y1={y}
        y2={y}
        stroke="var(--analytics-gridline)"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
    );
  });
}

function scaleFor(maximum) {
  if (!maximum) return 4n;
  const power = 10n ** BigInt(String(maximum).length - 1);
  const limit = [1n, 2n, 3n, 4n, 5n, 6n, 8n, 10n].map((step) => step * power).find((step) => step >= maximum);
  return (limit + 3n) / 4n * 4n;
}

function ScaleLabels({ ceiling, hasActivity, format }) {
  return (
    <div className="analytics-chart-scale" aria-hidden="true">
      {[4n, 3n, 2n, 1n, 0n].map((step) => <span key={String(step)}>
        {hasActivity || step === 0n ? format(ceiling * step / 4n) : "\u00a0"}
      </span>)}
    </div>
  );
}

function DailyDetails({ label, children }) {
  return (
    <div className="analytics-chart-details">
      <details>
        <summary className="font-semibold">{label}</summary>
        <div className="mt-1 overflow-x-auto">
          <table className="w-full text-left text-[11px] tabular-nums">{children}</table>
        </div>
      </details>
    </div>
  );
}

function VolumePanel({ daily, sample }) {
  const gradientId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const maximum = maxVolumePaise(daily);
  const ceiling = scaleFor(maximum);
  const inset = WIDTH / (2 * daily.length);
  const geometry = buildVolumeGeometry(daily, { width: WIDTH, height: HEIGHT, top: 8, bottom: 8, left: inset, right: inset, ceiling });

  return (
    <ChartFrame
      title="Successful top-up volume"
      subtitle="Top-up principal by request date"
      sample={sample}
    >
      <div className="analytics-chart-plot">
      <ScaleLabels ceiling={ceiling} hasActivity={maximum > 0n} format={(value) => `₹${compactInr.format(Number(value) / 100)}`} />
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="analytics-chart-graphic"
        role="img"
        aria-label="Daily successful top-up principal by request date"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#93decb" stopOpacity="0.66" />
            <stop offset="100%" stopColor="#ccefe7" stopOpacity="0.28" />
          </linearGradient>
        </defs>
        <GridLines baseline={geometry.baseline} plotHeight={geometry.plotHeight} intervals={4} />
        {geometry.area && <path d={geometry.area} fill={`url(#${gradientId})`} />}
        {geometry.line && (
          <path
            d={geometry.line}
            fill="none"
            stroke={VOLUME_COLOR}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {geometry.points.map((point) => (
          <circle key={point.date} cx={point.x} cy={point.y} r="3" fill="var(--analytics-surface)" stroke={VOLUME_COLOR} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <AxisLabels daily={daily} positions={geometry.points.map((point) => point.x)} />
      </div>
      <Legend items={[{ label: "Successful volume", color: VOLUME_COLOR }]} />
      <DailyDetails label="View daily principal values">
        <thead>
          <tr className="text-slate-500">
            <th scope="col" className="py-1 pr-2 font-medium">Date</th>
            <th scope="col" className="py-1 text-right font-medium">Successful principal</th>
          </tr>
        </thead>
        <tbody>
          {daily.map((bucket) => (
            <tr key={bucket.date} className="border-t border-slate-200/70">
              <th scope="row" className="py-1 pr-2 font-normal">{bucket.date}</th>
              <td className="py-1 text-right">{formatInrPaise(bucket.successfulVolumePaise)}</td>
            </tr>
          ))}
        </tbody>
      </DailyDetails>
    </ChartFrame>
  );
}

function OutcomesPanel({ daily, sample }) {
  const ceiling = scaleFor(BigInt(Math.max(0, ...daily.map((day) => day.requestCount))));
  const geometry = buildOutcomeGeometry(daily, { width: WIDTH, height: HEIGHT, top: 8, bottom: 8, ceiling: Number(ceiling) });
  const legend = [
    { label: "Successful", color: SUCCESS_COLOR },
    { label: "Failed or reversed", color: FAILED_COLOR },
    { label: "Unresolved", color: UNRESOLVED_COLOR },
  ];

  return (
    <ChartFrame
      title="Top-up outcomes"
      subtitle="Latest outcome by request date"
      sample={sample}
    >
      <div className="analytics-chart-plot">
      <ScaleLabels ceiling={ceiling} hasActivity={geometry.peak > 0} format={(value) => count.format(value)} />
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="analytics-chart-graphic"
        role="img"
        aria-label="Daily top-up outcomes by request date"
      >
        <GridLines baseline={geometry.baseline} plotHeight={geometry.plotHeight} intervals={4} />
        {geometry.bars.map((bar) => bar.rects.map((rect) => (
          <rect
            key={`${bar.date}-${rect.key}`}
            x={rect.x}
            y={rect.y}
            width={rect.width}
            height={rect.height}
            fill={rect.color}
            rx="1"
          />
        )))}
      </svg>
      <AxisLabels daily={daily} positions={geometry.bars.map((bar) => bar.x + bar.width / 2)} />
      </div>
      <Legend items={legend} />
      <DailyDetails label="View daily outcome values">
        <thead>
          <tr className="text-slate-500">
            <th scope="col" className="py-1 pr-2 font-medium">Date</th>
            <th scope="col" className="py-1 text-right font-medium">Successful</th>
            <th scope="col" className="py-1 text-right font-medium">Failed</th>
            <th scope="col" className="py-1 text-right font-medium">Reversed</th>
            <th scope="col" className="py-1 text-right font-medium">Unresolved</th>
            <th scope="col" className="py-1 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {daily.map((bucket) => (
            <tr key={bucket.date} className="border-t border-slate-200/70">
              <th scope="row" className="py-1 pr-2 font-normal">{bucket.date}</th>
              <td className="py-1 text-right">{count.format(bucket.successfulCount)}</td>
              <td className="py-1 text-right">{count.format(bucket.failedCount)}</td>
              <td className="py-1 text-right">{count.format(bucket.reversedCount)}</td>
              <td className="py-1 text-right">{count.format(bucket.unresolvedCount)}</td>
              <td className="py-1 text-right font-medium">{count.format(bucket.requestCount)}</td>
            </tr>
          ))}
        </tbody>
      </DailyDetails>
    </ChartFrame>
  );
}

export function AnalyticsCharts({ daily, sample }) {
  if (!Array.isArray(daily) || daily.length === 0) return null;
  return (
    <div className="analytics-charts">
      <VolumePanel daily={daily} sample={sample} />
      <OutcomesPanel daily={daily} sample={sample} />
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
            <div className="analytics-skeleton mt-3 h-44 w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
