import { useState } from "react";
import { Card, Choices, Counter, number, money, percent, delta } from "./Primitives.jsx";
import { compareCsv } from "./model.js";
import { TimeChart, dateRow, offsetDay } from "../reporting/TimeChart.jsx";
import { hourlyRows } from "../reporting/chartSeries.js";
import { GatewayPerformance } from "./GatewayPerformance.jsx";
import { gatewayLabel } from "./gatewayScope.js";
import { Payments } from "./Payments.jsx";

const modes = [["successfulPrincipalPaise","Amount"],["attempts","Transactions"]];
function Trend({ data }) {
  const [mode,setMode] = useState("successfulPrincipalPaise");
  const fmt=mode==="attempts"?number:money;
  const rows=data.trend.unit==="hour"?hourlyRows(data.trend.buckets,mode):data.trend.buckets.map((b,i)=>dateRow(offsetDay(data.window.startDate,i),b.current[mode],b.previous[mode]));
  const before=BigInt(data.totals.previous[mode]), now=BigInt(data.totals.current[mode]);
  const change=before?Number((now-before)*10000n/before)/100:null;
  return <Card title={data.gateway?gatewayLabel(data.gateway)+" performance":"Transaction performance"} info={data.gateway?"Selected gateway Add Money only. Amount counts successful wallet-credit principal, not revenue. Compared with the previous period of equal elapsed duration.":"Current versus previous period of the same length and elapsed time. Amount counts successful Add Money wallet credit, BBPS bill and funded DMT payout principal; not revenue. Transactions includes every initiated attempt. Latest recorded outcomes."}>
    <div className="ai-between"><div className="ai-chart-head"><strong><Counter key={mode} value={now} currency={mode!=="attempts"}/></strong>{change!==null&&<span className="ai-growth-chip" data-tone={change<0?"down":change>0?"up":"neutral"}>{change>0?"+":""}{change.toLocaleString("en-IN",{maximumFractionDigits:1})}%</span>}<span className="ai-prior-value">Previous: {fmt(before)}</span></div>
      <Choices choices={modes} value={mode} onChange={setMode} label="Trend measure"/></div>
    <TimeChart key={mode} rows={rows} format={fmt} previous futureHours={data.trend.unit==="hour"} label="Transaction performance"/>
  </Card>;
}
function BusinessInsights({ data }) {
  const insights=data.insights.filter(i=>i.title!=="No rule-based signals");
  return <Card title="Business insights" info="Signals are based on minimum activity thresholds and changes between comparable periods. Reconciliation flags are always surfaced.">
    <div className="ai-insights">{insights.length?insights.map(i=><article key={i.title} data-tone={i.type}><span className="ai-insight-dot" aria-hidden="true"/><div><b>{i.title}</b><p>{i.detail}</p></div></article>):<div className="ai-insight-empty"><b>No significant changes</b><p>Insights will appear as transaction activity grows.</p></div>}</div>
  </Card>;
}
function ServiceShare({ data }) {
  const total=BigInt(data.totals.current.successfulPrincipalPaise);
  return <Card title="Service contribution" info="Share of successful transaction amount, not platform revenue.">
    <div className="ai-service-share">{data.services.map((s,i)=>{
      const share=total?Number(BigInt(s.current.successfulPrincipalPaise)*10000n/total)/100:0;
      return <div key={s.name}><div className="ai-between"><span><i style={{background:["#237fc6","#65aee6","#8acbd4"][i]}}/>{s.name}</span><b>{money(s.current.successfulPrincipalPaise)}</b></div><div className="ai-track"><div style={{width:share+"%"}}/></div><small>{total?percent(share):"—"} of total</small></div>;
    })}</div>
  </Card>;
}
function ServiceComparison({ data, sample }) {
  const rows=data.services;
  function download(){
    if(sample)return;
    const url=URL.createObjectURL(new Blob([compareCsv(rows)],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download=`payteam-services-${data.gateway??"all"}-${data.window.startDate}-${data.window.endDate}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <Card title="Service performance" info="Success rate = successful / (successful + failed + reversed + refunded). Excludes unresolved and cancelled transactions. Amount is successful principal, not revenue." action={!sample&&<button className="ai-button" onClick={download}>Export CSV</button>}>
    <div className="ai-scroll"><table><thead><tr>{["Service","Transactions","Successful amount","Previous amount","Success rate","Rate change"].map(s=><th key={s}>{s}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.name}><th>{r.name}</th><td>{number(r.current.attempts)}</td><td className="ai-cell-strong">{money(r.current.successfulPrincipalPaise)}</td><td>{money(r.previous.successfulPrincipalPaise)}</td><td>{percent(r.current.successRate)}</td><td>{r.current.successRate===null?"—":delta(r.current.successRate,r.previous.successRate)}</td></tr>)}</tbody></table></div>
  </Card>;
}
export function Overview({data,sample}) {
  return <>
    <Trend data={data}/>
    <div className={data.gateway?"ai-overview-scoped":"ai-grid"}><BusinessInsights data={data}/>{!data.gateway&&<ServiceShare data={data}/>}</div>
    <GatewayPerformance data={{...data.paymentDetails,window:data.window,asOf:data.asOf}} sample={sample}/>
  </>;
}
export function Transactions({ data, sample }) {
  return <>
    <ServiceComparison data={data} sample={sample}/>
    <Payments sample={sample} data={{...data.paymentDetails,window:data.window,asOf:data.asOf}}/>
  </>;
}
