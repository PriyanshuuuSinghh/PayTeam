import { useState } from "react";
import { Card, Stat, Choices, number, money, percent, delta } from "./Primitives.jsx";
import { compareCsv, percentOf } from "./model.js";
import { volumeDelta } from "../analyticsChartModel.js";

const modes = [["successfulPrincipalPaise","Principal"],["attempts","Attempts"]];
const fmt = (n,key) => key === "attempts" ? number(n) : money(n);
function Trend({ trend }) {
  const [mode,setMode] = useState("successfulPrincipalPaise");
  const max = trend.buckets.reduce((m,b)=>[b.current[mode],b.previous[mode]].reduce((x,v)=>BigInt(v)>x?BigInt(v):x,m),0n);
  return <Card title="Activity trend" detail="Selected period compared with the matching prior period">
    <Choices choices={modes} value={mode} onChange={setMode} label="Trend metric"/>
    <div className="ai-trend" role="img" aria-label="Current and previous period activity bars">
      {trend.buckets.map((b,i)=><div className="ai-slot" key={i} title={`${trend.unit==="hour"?String(i).padStart(2,"0")+":00":"Day "+(i+1)} · Current ${fmt(b.current[mode],mode)} · Prior ${fmt(b.previous[mode],mode)}`}>
        <div className="ai-pair"><i style={{height:percentOf(b.previous[mode],max)+"%"}}/><i style={{height:percentOf(b.current[mode],max)+"%"}}/></div>
        <small>{i%Math.max(1,Math.ceil(trend.buckets.length/8))===0?(trend.unit==="hour"?String(i).padStart(2,"0")+":00":i+1):""}</small>
      </div>)}
      {!trend.buckets.length && <p>No elapsed time in this period.</p>}
    </div><div className="ai-legend"><span>● Current</span><span>● Prior</span></div>
  </Card>;
}
function Heatmap({ matrix }) {
  const max=Math.max(1,...matrix.flat().filter(n=>n!==null));
  return <Card title="Activity heatmap" detail="All initiated attempts by weekday and hour · IST">
    <div className="ai-scroll"><div className="ai-heat">
      <span/>{Array.from({length:24},(_,h)=><small key={h}>{h%3===0?String(h).padStart(2,"0"):""}</small>)}
      {matrix.map((row,d)=><div className="ai-heat-row" key={d}><span>{["Mon","Tue","Wed","Thu","Fri","Sat","Sun"][d]}</span>{row.map((n,h)=><i key={h} title={`${["Mon","Tue","Wed","Thu","Fri","Sat","Sun"][d]} ${h}:00 · ${n===null?"Not observed":n+" attempts"}`} aria-label={n===null?"Not observed":n+" attempts"} className={n===null?"ai-unobserved":""} style={n!==null?{"--intensity":n?0.2+0.8*n/max:0.08}:{}}/>)}</div>)}
    </div></div><div className="ai-legend">Lighter = fewer attempts · Hatched = outside the observed range</div>
  </Card>;
}
export function Overview({ data }) {
  const {current:c,previous:p}=data.totals;
  return <>
    <div className="ai-stats"><Stat accent title="Successful principal" value={c.successfulPrincipalPaise} currency detail={volumeDelta(c.successfulPrincipalPaise,p.successfulPrincipalPaise).text+" · matched prior period"}/><Stat title="Initiated attempts" value={c.attempts} detail={number(p.attempts)+" in prior period"}/><Stat title="Resolved success rate" text={percent(c.successRate)} detail="Excludes unresolved and cancelled"/><Stat title="Reconciliation flags" value={c.reconciliationRequired} detail={number(c.unresolved)+" unresolved total"}/></div>
    <div className="ai-grid"><Trend trend={data.trend}/><Card title="Business insights" detail="Rule-based signals from the selected and matched prior periods"><div className="ai-insights">{data.insights.map(i=><article key={i.title} data-tone={i.type}><b>{i.title}</b><p>{i.detail}</p></article>)}</div></Card></div>
    <Heatmap matrix={data.heatmap}/><Card title="Service comparison" detail="Successful service principal, not platform revenue"><Comparison rows={data.services}/></Card>
  </>;
}
function Comparison({ rows }) {
  return <div className="ai-scroll"><table><thead><tr>{["Group","Attempts","Successful principal","Prior principal","Resolved success","Rate change"].map(s=><th key={s}>{s}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.name}><th>{r.name}</th><td>{number(r.current.attempts)}</td><td>{money(r.current.successfulPrincipalPaise)}</td><td>{money(r.previous.successfulPrincipalPaise)}</td><td>{percent(r.current.successRate)}</td><td>{r.current.successRate===null?"—":delta(r.current.successRate,r.previous.successRate)}</td></tr>)}</tbody></table>{!rows.length && <p>No activity for this group.</p>}</div>;
}
export function Explore({ data }) {
  const [group,setGroup]=useState("services");
  const rows=data[group];
  function download(){
    const url=URL.createObjectURL(new Blob([compareCsv(rows)],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download=`payteam-analytics-${data.window.startDate}-${data.window.endDate}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <><Trend trend={data.trend}/><Card title="Compare activity" detail="Select a breakdown and export aggregate metrics"><div className="ai-between"><Choices label="Breakdown" choices={[["services","Services"],["gateways","Gateways"]]} value={group} onChange={setGroup}/><button className="ai-button" onClick={download}>Export CSV</button></div><Comparison rows={rows}/></Card></>;
}
