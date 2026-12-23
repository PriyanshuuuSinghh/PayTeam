import { Card, Counter, number, percent } from "./Primitives.jsx";
import { volumeDelta } from "../analyticsChartModel.js";
import { TimeChart, dateRow } from "../reporting/TimeChart.jsx";
import { percentOf } from "./model.js";
import { coinUnits, formatCoins, formatCoinUnits } from "./rewardsModel.js";

function RewardBars({rows}) {
  const max=rows.reduce((m,r)=>coinUnits(r.coins)>m?coinUnits(r.coins):m,0n);
  return <div className="ai-reward-bars">
    {rows.map(r=><div key={r.name}>
      <div className="ai-between"><span>{r.name}</span><b>{formatCoins(r.coins)} coins</b></div>
      <div className="ai-track"><div style={{width:percentOf(coinUnits(r.coins),max)+"%"}}/></div>
      <small className="ai-note">{number(r.transactions)} rewarded transactions · {number(r.customers)} customers</small>
    </div>)}
    {!rows.length&&<p className="ai-note">No credited coins in this period.</p>}
  </div>;
}
function IssuanceTrend({days, total, change}) {
  return <Card title="Daily coin distribution" info="Gross coins credited by posting date, even if the original transaction was initiated earlier. Not outstanding balances or a monetary liability.">
    <div className="ai-chart-head"><strong><Counter value={coinUnits(total)} formatter={formatCoinUnits}/> coins</strong><span>{change}</span></div>
    <TimeChart rows={days.map(d=>dateRow(d.date,coinUnits(d.coins)))} format={formatCoinUnits} bars label="Daily coin distribution"/>
  </Card>;
}

export function Rewards({data}) {
  const previous=coinUnits(data.previousCoins), current=coinUnits(data.coins);
  const change=previous?volumeDelta(current,previous).text+" vs previous period":"Previous: 0 coins";
  return <>
    <IssuanceTrend days={data.daily} total={data.coins} change={change}/>
    <div className="ai-grid">
      <Card title="Coins by service" info="Coins credited from verified reward sources."><RewardBars rows={data.services}/></Card>
      <Card title="Coins by scheme" info="Up to 10 schemes, ranked by coins credited."><RewardBars rows={data.schemes.map(r=>({...r,name:"Scheme #"+r.name}))}/></Card>
    </div>
    <Card title="Reward effectiveness" info="Successful Add Money and BBPS transactions initiated in the selected dates. Rewarded and non-rewarded customers are descriptive groups; this comparison does not establish that rewards caused repeat activity.">
      <div className="ai-between"><span>Transactions receiving rewards</span><strong>{percent(data.penetration.rate)}</strong></div>
      <p className="ai-note">{number(data.penetration.rewardedTransactions)} of {number(data.penetration.eligibleTransactions)} successful transactions received coins by the cutoff.</p>
      <div className="ai-track"><div style={{width:(data.penetration.rate??0)+"%"}}/></div>
      <h3 className="ai-subheading">Repeat transaction behaviour</h3>
      {[[ "Customers receiving rewards",data.repeat.rewarded],[ "Customers not receiving rewards",data.repeat.unrewarded]].map(([label,r])=><div key={label}><div className="ai-between"><span>{label}</span><b>{percent(r.rate)}</b></div><div className="ai-track"><div style={{width:(r.rate??0)+"%"}}/></div><small className="ai-note">{number(r.repeat)} of {number(r.customers)} customers made at least two successful transactions.</small></div>)}
    </Card>
  </>;
}
