import { Card, Counter, number, percent } from "./Primitives.jsx";
import { TimeChart, dateRow } from "../reporting/TimeChart.jsx";

const steps = [
  ["registered","Registered"],
  ["submitted","KYC submitted"],
  ["approved","KYC approved"],
  ["firstPayment","First successful transaction"],
];
export function CustomerGrowth({data}) {
  const {funnel:f,previousRegistrations:p}=data;
  const change=p?percent((Math.abs(f.registered-p)/p)*100):null;
  return <>
    <Card title="New customers" info="New customer registrations compared with the previous period of equal elapsed duration.">
      <div className="ai-chart-head"><strong><Counter value={f.registered}/></strong>{p>0&&<span className="ai-growth-chip" data-tone={f.registered>p?"up":f.registered<p?"down":"neutral"}>{(f.registered>p?"↑ ":f.registered<p?"↓ ":"")+change+" vs previous"}</span>}<span>Previous: {number(p)}</span></div>
      <TimeChart rows={data.days.map(d=>dateRow(d.date,d.current,d.previous))} format={number} previous label="New customer registrations"/>
    </Card>
    <div className="ai-grid">
      <Card title="Customer onboarding funnel" info="Current progress of customers registered in the selected dates. KYC submitted includes submitted, under review, approved and rejected. First successful transaction counts currently approved customers with a recorded successful transaction after registration.">
        {steps.map(([key,label])=><div key={key} className="ai-funnel-step"><div className="ai-between"><span>{label}</span><b>{number(f[key])} {f.registered>0&&<small>· {percent(f[key]/f.registered*100)}</small>}</b></div><div className="ai-track"><div style={{width:(f.registered?f[key]/f.registered*100:0)+"%"}}/></div></div>)}
      </Card>
      <Card title="Where customers need help" info="Non-overlapping groups of customers registered in the selected dates. Current progress includes activity after the selected dates; not a historical snapshot.">
        <div className="ai-bottlenecks">{[
          ["KYC not submitted",f.registered-f.submitted],
          ["KYC not approved",f.submitted-f.approved],
          ["Approved but no successful transaction",f.approved-f.firstPayment],
        ].map(([label,n])=><div className="ai-between" key={label}><span>{label}</span><strong>{number(n)}</strong></div>)}</div>
        {!f.registered&&<p className="ai-note">No customers registered during these dates.</p>}
      </Card>
    </div>
  </>;
}
