import { Card, Stat, Bars, number, money, percent } from "./Primitives.jsx";
import { AnalyticsUnresolved } from "../AnalyticsUnresolved.jsx";
export function Payments({data}) {
  const t=data.totals;
  const pg5=data.gateways.find(g=>g.name==="SILVER_PG_5");
  return <>
    <div className="ai-stats"><Stat accent title="Add Money attempts" value={t.attempts} detail="All gateways"/><Stat title="Resolved success rate" text={percent(data.successRate)} detail="Successful / (successful + failed + reversed)"/><Stat title="Failed payments" value={t.failed} detail={number(t.reversed)+" reversed separately"}/><Stat title="Unresolved" value={t.unresolved} detail={number(t.flagged)+" reconciliation-flagged"}/></div>
    <div className="ai-grid"><Card title="Payment conversion funnel" detail="Nested evidence for the selected initiation cohort"><Bars rows={data.funnel}/><small className="ai-note">Wallet credit may occur later for delayed settlement. Missing stage evidence does not imply a failure.</small></Card><Card title="Failure intelligence" detail="Resolved FAILED attempts · persisted reason categories"><Bars rows={data.failures}/><small className="ai-note">Unclassified reasons are not inferred from provider payloads.</small></Card></div>
    <Card title="Gateway intelligence" detail="All Add Money gateways · median duration of resolved attempts with valid timestamps">
      <div className="ai-scroll"><table><thead><tr>{["Gateway","Attempts","Successful principal","Resolved success","Median resolution","Flags"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{data.gateways.map(g=><tr key={g.name}><th>{g.name.replaceAll("_"," ")}</th><td>{number(g.attempts)}</td><td>{money(g.successfulPrincipalPaise)}</td><td>{percent(g.successRate)} <small>({number(g.successful+g.failed+g.reversed)} resolved)</small></td><td>{g.medianSeconds===null?"—":g.medianSeconds.toLocaleString("en-IN",{maximumFractionDigits:1})+" s"} <small>({number(g.latencyCount)} samples)</small></td><td>{number(g.flagged)}</td></tr>)}</tbody></table></div>
      <div className="ai-between"><small className="ai-note">Existing Silver PG 5 pending / initiated request review</small><AnalyticsUnresolved figures={{window:data.window,asOf:data.asOf,totals:{unresolvedRequests:pg5?.unresolved??0}}} sample={false}/></div>
    </Card>
  </>;
}
