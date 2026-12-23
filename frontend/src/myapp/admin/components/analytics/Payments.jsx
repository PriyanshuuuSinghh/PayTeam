import { Card, Bars } from "./Primitives.jsx";
import { GatewayPerformance } from "./GatewayPerformance.jsx";
export function Payments({data,sample=false}) {
  return <>
    <div className="ai-grid">
      <Card title="Add Money payment funnel" info="Recorded stages from initiation to wallet credit. Delayed settlement or missing stage evidence does not imply a failed payment.">
        <Bars rows={data.funnel}/>
      </Card>
      <Card title="Add Money payment failure reasons" info="Recorded reasons for failed Add Money payments, excluding unresolved and reversed payments.">
        {data.totals.failed?<Bars rows={data.failures}/>:<p className="ai-empty">No failed payments</p>}
      </Card>
    </div>
    <GatewayPerformance data={data} sample={sample} review/>
  </>;
}
