import { Info } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatInrPaise } from "../analyticsChartModel.js";
import { percentOf } from "./model.js";
export const number = n => n.toLocaleString("en-IN");
export const money = n => BigInt(n) < 0n ? "−" + formatInrPaise(-BigInt(n)) : formatInrPaise(n);
export const percent = n => n === null ? "—" : n.toLocaleString("en-IN", { maximumFractionDigits: 2 }) + "%";
export const delta = (a,b) => b === null ? "No comparison" : Number(a)-Number(b) === 0 ? "No change" : `${Number(a)-Number(b)>0?"+":""}${(Number(a)-Number(b)).toFixed(2)} pp`;
export function Counter({ value, currency = false, formatter }) {
  const target = BigInt(value);
  const last = useRef(0n);
  const [shown, setShown] = useState(0n);
  useEffect(() => {
    const start = last.current;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || start === target) {
      last.current = target; setShown(target); return;
    }
    let id, origin;
    const frame = now => {
      origin ??= now;
      const t = Math.min((now-origin)/700,1);
      last.current = start + (target-start)*BigInt(Math.round((1-(1-t)**3)*1000))/1000n;
      setShown(last.current);
      if (t < 1) id = requestAnimationFrame(frame);
    };
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, [target]);
  const format=formatter??(currency?money:number);
  return <span aria-label={format(target)}>{format(shown)}</span>;
}
export function Card({ title, detail, info, action, children, className = "" }) {
  return <section className={"ai-glass "+className}><header className="ai-card-head"><div><h2>{title}</h2>{detail && <p>{detail}</p>}</div><div className="ai-card-actions">{action}{info&&<details className="ai-info"><summary aria-label={"About "+title}><Info size={17} aria-hidden="true"/></summary><div className="ai-info-pop">{info}</div></details>}</div></header>{children}</section>;
}
export function Stat({ title, value, currency, detail, text, accent }) {
  return <section className={"ai-glass ai-stat "+(accent?"ai-accent":"")}><span>{title}</span><strong>{text ?? <Counter value={value} currency={currency}/>}</strong><small>{detail}</small></section>;
}
export function Bars({ rows, valueKey="count", currency=false }) {
  const max = rows.reduce((m,r)=>BigInt(r[valueKey])>m?BigInt(r[valueKey]):m,0n);
  return <div className="ai-bars">{rows.map(r=><div key={r.name}><div className="ai-between"><span>{r.name}</span><b>{currency?money(r[valueKey]):number(r[valueKey])}{currency && valueKey!=="count" && <small> · {number(r.count)} attempts</small>}</b></div><div className="ai-track"><div style={{width:percentOf(r[valueKey],max)+"%"}}/></div></div>)}</div>;
}
export function Choices({ choices, value, onChange, label }) {
  return <div className="ai-choices" role="group" aria-label={label}>{choices.map(([key,name])=><button type="button" key={key} aria-pressed={value===key} onClick={()=>onChange(key)}>{name}</button>)}</div>;
}
export function Donut({ count, total, label }) {
  const share = total ? count / total * 100 : 0;
  return <div className="ai-donut" style={{"--share":share+"%"}}><div><strong>{total ? percent(share) : "—"}</strong><span>{label}</span></div></div>;
}
