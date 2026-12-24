import { memo, useMemo, useState } from "react";
import { count } from "../../../../components/workspace/format.js";
import { formatDashboardPaise } from "../dashboardFinancialModel.js";
import { formatAnalyticsPeriod } from "../analyticsDateRange.js";
import { volumeDelta } from "../analyticsChartModel.js";
import { TimeChart, dateRow } from "../reporting/TimeChart.jsx";

function DailyTrendView({ days }) {
  const [mode,setMode]=useState("successfulPrincipalPaise");
  const rows=useMemo(()=>days.map(d=>{
    const row=dateRow(d.date,d[mode]);
    return {...row,fullLabel:row.fullLabel+(d.partial?" (partial)":"")};
  }),[days,mode]);
  const fmt=mode==="attempts"?value=>count.format(value):formatDashboardPaise;
  return <article className="glass panel enter daily-trend" aria-labelledby="fin-trend">
    <header className="phead"><div><h2 id="fin-trend">Daily transaction trend</h2><p className="subtitle">Initiated transactions by IST date · last day may be partial</p></div>
      <div className="switch" role="group" aria-label="Daily trend measure">
        <button type="button" aria-pressed={mode==="successfulPrincipalPaise"} onClick={()=>setMode("successfulPrincipalPaise")}>Volume</button>
        <button type="button" aria-pressed={mode==="attempts"} onClick={()=>setMode("attempts")}>Attempts</button>
      </div>
    </header>
    <TimeChart key={mode} rows={rows} format={fmt} label="Daily transaction trend"/>
    <details className="daily-values"><summary>Daily values</summary><div className="daily-table"><table><thead><tr><th>Date</th><th>Successful amount</th><th>Attempts</th><th>Day-over-day volume</th></tr></thead><tbody>{days.map((d,i)=><tr key={d.date}><th>{formatAnalyticsPeriod({startDate:d.date,endDate:d.date})}{d.partial?" (partial)":""}</th><td>{formatDashboardPaise(d.successfulPrincipalPaise)}</td><td>{count.format(d.attempts)}</td><td>{d.partial||!i||!BigInt(days[i-1].successfulPrincipalPaise)?"—":volumeDelta(d.successfulPrincipalPaise,days[i-1].successfulPrincipalPaise).text}</td></tr>)}</tbody></table></div></details>
  </article>;
}

export const DailyTrend = memo(DailyTrendView);
