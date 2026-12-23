import { useId, useState } from "react";
import { formatDayLabel } from "../analyticsChartModel.js";
import { formatAnalyticsPeriod } from "../analyticsDateRange.js";
import { chartScale, chartMode, seriesSegments, chartFraction } from "./chartSeries.js";
import "../adaptiveCharts.css";

export const fullDate = date => formatAnalyticsPeriod({startDate:date,endDate:date});
export const offsetDay = (date,index) => new Date(Date.parse(date+"T00:00:00Z")+index*86400000).toISOString().slice(0,10);

const present = v => v!=null;
const textValue = (v,format) => present(v)?format(v):"Not available";

function SinglePeriod({row,previous,format,label,maximum}) {
  const items=[{name:previous?"Selected period":(row.fullLabel??row.label),value:row.current,key:"current"}];
  if(previous) items.push({name:"Previous comparable period",value:row.previous,key:"previous"});
  return <div className="pt-chart-single" role="group" aria-label={label+", "+(row.fullLabel??row.label)}>
    {previous&&<p className="pt-chart-period">{row.fullLabel??row.label}</p>}
    <div className="pt-chart-comparison" style={{"--columns":items.length}}>
      {items.map(item=><div className="pt-chart-column" key={item.key}>
        <strong className="pt-chart-exact">{textValue(item.value,format)}</strong>
        <div className="pt-chart-column-plot" aria-hidden="true">
          {present(item.value)&&<div className={"pt-chart-glass-bar "+item.key} style={{height:(chartFraction(item.value,maximum)*100)+"%"}}/>}
        </div>
        <span>{item.name}</span>
      </div>)}
    </div>
    {maximum===0n&&<p className="pt-chart-empty">No recorded activity</p>}
  </div>;
}

export function TimeChart({rows,format,previous=false,label="Trend",bars=false,futureHours=false}) {
  const id=useId(), [hover,setHover]=useState(null);
  // Do not let unused prior values influence chart selection.
  const visible=previous?rows:rows.map(r=>({...r,previous:null}));
  const detectedMode=chartMode(visible,bars);
  const mode=detectedMode==="empty"&&futureHours&&rows.length?"bars":detectedMode;
  const {maximum,step}=chartScale(visible,previous);
  const ticks=step>0n?Array.from({length:Number(maximum/step)+1},(_,i)=>step*BigInt(i)):[0n];
  const isBar=mode==="bars";
  const left=Math.max(64,Math.max(...ticks.map(t=>format(t).length))*6.5+18),right=Math.max(left+400,728),top=22,bottom=202;
  const slot=(right-left)/Math.max(1,rows.length);
  const x=i=>isBar?left+(i+.5)*slot:left+i*(right-left)/Math.max(1,rows.length-1);
  const y=v=>bottom-chartFraction(v,maximum)*(bottom-top);
  const path=segment=>segment.map(({index,value},i)=>(i?"L":"M")+x(index)+" "+y(value)).join(" ");
  const futureStart=futureHours?visible.findIndex((r,i)=>r.current==null&&visible.slice(i).every(v=>v.current==null&&v.previous==null)):-1;
  const futureX=futureStart>0?(x(futureStart-1)+x(futureStart))/2:left;
  const active=hover!==null?visible[hover]:null;
  const maxBar=Math.min(42,slot*(previous ? .34 : .64));
  const barX=(i,key)=>x(i)-maxBar/2+(previous?(key==="current"?-1:1)*(maxBar/2+1):0);
  const keys=previous?["previous","current"]:["current"];
  return <div className="pt-adaptive-chart">
    {mode==="empty"?<div className="pt-chart-empty" role="status">No data for this period</div>:
      mode==="comparison"?<SinglePeriod row={visible[0]} previous={previous} format={format} maximum={maximum} label={label}/>:
      <>
        <div className="pt-chart-scroll">
          <svg className="pt-chart-svg" viewBox={`0 0 ${right+28} 240`} role="img" aria-label={label}>
            <defs>
              <linearGradient id={id+"area"} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#49a9e5" stopOpacity=".3"/><stop offset="100%" stopColor="#2781ce" stopOpacity=".015"/></linearGradient>
              <linearGradient id={id+"current"} x1="0" y1="0" x2=".25" y2="1"><stop offset="0%" stopColor="#d5f6ff"/><stop offset="27%" stopColor="#79c9f4"/><stop offset="100%" stopColor="#247fc6"/></linearGradient>
              <linearGradient id={id+"previous"} x1="0" y1="0" x2=".25" y2="1"><stop offset="0%" stopColor="#effaff"/><stop offset="100%" stopColor="#8ba9c3"/></linearGradient>
            </defs>
            {futureStart>=0&&<rect x={futureX} y={top} width={right-futureX} height={bottom-top} fill="currentColor" opacity=".05" rx="4"/>}
            {ticks.map(t=><g key={String(t)}>
              <line x1={left} x2={right} y1={y(t)} y2={y(t)} stroke="currentColor" strokeDasharray={t?"3 5":undefined} opacity=".15"/>
              <text x={left-9} y={y(t)+4} textAnchor="end" fontSize="11" fill="currentColor">{format(t)}</text>
            </g>)}
            {!isBar&&seriesSegments(visible,"current").filter(s=>s.length>1).map(s=><path key={s[0].index} d={path(s)+" L"+x(s.at(-1).index)+" "+bottom+" L"+x(s[0].index)+" "+bottom+" Z"} fill={`url(#${id}area)`} className="pt-chart-area"/>)}
            {!isBar&&keys.flatMap(key=>seriesSegments(visible,key).filter(s=>s.length>1).map(s=><path key={key+s[0].index} d={path(s)} className={"pt-chart-line "+key} strokeWidth={key==="current"?2.5:1.7} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={key==="previous"?"5 5":undefined} fill="none"/>))}
            {active&&keys.some(k=>present(active[k]))&&<line x1={x(hover)} x2={x(hover)} y1={top} y2={bottom} stroke="#247fc6" opacity=".25" strokeDasharray="3 4"/>}
            {visible.map((r,i)=><g key={i}>
              {keys.map(key=>present(r[key])&&(isBar?(BigInt(r[key])===0n?<line key={key} x1={barX(i,key)} x2={barX(i,key)+maxBar} y1={bottom} y2={bottom} className={"pt-chart-line "+key} strokeWidth="2"/>:<rect key={key} x={barX(i,key)} y={y(r[key])} width={maxBar} height={bottom-y(r[key])} rx={Math.min(5,maxBar/3)} fill={`url(#${id}${key})`} stroke="#d3efff" strokeWidth=".7" className="pt-chart-bar"/>):<circle key={key} cx={x(i)} cy={y(r[key])} r={hover===i?4.2:2.8} className={"pt-chart-point "+key} strokeWidth="1.6"/>))}
              {(i===0||i===rows.length-1||i%Math.max(1,Math.ceil(rows.length/7))===0&&i<rows.length-1-Math.floor(rows.length/14))&&<text x={x(i)} y="225" textAnchor="middle" fontSize="11" fill="currentColor">{r.label}</text>}
              {keys.some(k=>present(r[k]))&&<rect x={x(i)-slot/2} y={top} width={slot} height={bottom-top} fill="transparent" tabIndex={0} role="img"
                aria-label={(r.fullLabel??r.label)+": "+textValue(r.current,format)+(previous?" · Previous: "+textValue(r.previous,format):"")}
                onPointerEnter={()=>setHover(i)} onPointerLeave={()=>setHover(null)} onFocus={()=>setHover(i)} onBlur={()=>setHover(null)}/>}
            </g>)}
            {maximum===0n&&<text x={(left+right)/2} y={(top+bottom)/2} textAnchor="middle" fontSize="13" fill="currentColor" opacity=".7">{detectedMode==="empty"?"No elapsed time":"No recorded activity"}</text>}
          </svg>
        </div>
        {(previous||futureStart>=0||active)&&<div className="pt-chart-meta">
          <div className="pt-chart-legend">{previous&&<><span><i/>Current</span><span><i className={isBar?"prior-bar":"prior"}/>Previous comparable period</span></>}{futureStart>=0&&<span><i className="future"/>Not yet elapsed</span>}</div>
          {active&&keys.some(k=>present(active[k]))&&<div className="pt-chart-tooltip" role="status"><b>{active.fullLabel??active.label}</b><span>{textValue(active.current,format)}</span>{previous&&<span>Previous: {textValue(active.previous,format)}</span>}</div>}
        </div>}
      </>}
    <table className="pt-chart-sr-table"><caption>{label} values</caption><thead><tr><th>Date / time (IST)</th><th>Current</th>{previous&&<th>Previous</th>}</tr></thead><tbody>{visible.map((r,i)=><tr key={i}><th>{r.fullLabel??r.label}</th><td>{textValue(r.current,format)}</td>{previous&&<td>{textValue(r.previous,format)}</td>}</tr>)}</tbody></table>
  </div>;
}
export function dateRow(date,current,previous=null) {
  return {label:formatDayLabel(date),fullLabel:fullDate(date),current,previous};
}
