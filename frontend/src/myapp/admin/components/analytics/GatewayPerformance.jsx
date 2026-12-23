import { Card, number, money, percent } from "./Primitives.jsx";
import { gatewayLabel } from "./gatewayScope.js";
import { AnalyticsUnresolved } from "../AnalyticsUnresolved.jsx";

export function GatewayPerformance({data, sample=false, review=false}) {
  const pg5=data.gateways.find(g=>g.name==="SILVER_PG_5");
  return <Card title="Gateway performance" info="Add Money gateway results for the selected dates. Zero transactions do not indicate a gateway's operational status. Success rate excludes unresolved payments; median time uses recorded resolution timestamps.">
    <div className="ai-scroll"><table className="ai-gateway-table"><thead><tr>
      {["Gateway","Transactions","Successful amount","Success rate","Median time","Unresolved","Review"].map(x=><th key={x}>{x}</th>)}
    </tr></thead><tbody>{data.gateways.map(g=><tr key={g.name}>
      <th><span className="ai-gateway-name">{gatewayLabel(g.name)}</span>{!g.attempts&&<small className="ai-gateway-empty">No activity</small>}</th>
      <td>{number(g.attempts)}</td>
      <td className="ai-cell-strong">{money(g.successfulPrincipalPaise)}</td>
      <td>{g.successRate===null?"—":<><span className="ai-gateway-rate">{percent(g.successRate)}</span><span className="ai-gateway-meter"><i style={{width:g.successRate+"%"}}/></span></>}</td>
      <td>{g.medianSeconds===null?"—":g.medianSeconds.toLocaleString("en-IN",{maximumFractionDigits:1})+" s"}</td>
      <td>{number(g.unresolved)}</td>
      <td>{number(g.flagged)}</td>
    </tr>)}</tbody></table></div>
    {review&&!sample&&pg5&&<div className="ai-between"><small className="ai-note">Silver PG 5 unresolved payments</small><AnalyticsUnresolved figures={{window:data.window,asOf:data.asOf,totals:{unresolvedRequests:pg5.unresolved}}} sample={false}/></div>}
  </Card>;
}
