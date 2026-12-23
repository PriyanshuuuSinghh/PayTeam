import { Card, Counter, Bars, money, number } from "./Primitives.jsx";
import { TimeChart, dateRow } from "../reporting/TimeChart.jsx";

export function Settlements({data}) {
  return <>
    <Card title="Settled Add Money amount" info="Gross Add Money settlement credits posted to MAIN wallets during the selected dates; not net cash flow.">
      <div className="ai-chart-head"><strong><Counter value={data.postedPrincipalPaise} currency/></strong></div>
      <TimeChart rows={data.daily.map(d=>dateRow(d.date,d.amountPaise))} format={money} label="Daily settled Add Money credits"/>
    </Card>
    <div className="ai-grid">
      <Card title="Funds awaiting settlement" detail="Current backlog · T+1" info="Confirmed T+1 Add Money payments awaiting release, regardless of the selected dates. Flagged and unclassified payments are excluded.">
        <div className="ai-chart-head"><strong><Counter value={data.awaitingPrincipalPaise} currency/></strong><span>{number(data.awaitingCount)} payments</span></div>
        <Bars rows={data.buckets} valueKey="amountPaise" currency/>
      </Card>
      <Card title="Settlements needing attention" detail="Current backlog" info="Selected dates do not filter this section. Elapsed age is not a contractual settlement deadline. Flagged and unclassified payments are excluded from the ageing chart.">
        <div className="ai-bottlenecks"><div className="ai-between"><span>Awaiting release for 24 hours or more</span><strong>{money(data.aged24hPrincipalPaise)}</strong></div><div className="ai-between"><span>Require reconciliation</span><strong>{number(data.reconciliationCount)}</strong></div><div className="ai-between"><span>Missing or inconsistent release evidence</span><strong>{number(data.unclassifiedCount)}</strong></div></div>
      </Card>
    </div>
  </>;
}
