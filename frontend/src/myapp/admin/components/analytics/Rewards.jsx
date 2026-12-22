import { Card, Stat, Counter, number, percent } from "./Primitives.jsx";
import { volumeDelta } from "../analyticsChartModel.js";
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
function IssuanceTrend({days}) {
  const max=days.reduce((m,r)=>coinUnits(r.coins)>m?coinUnits(r.coins):m,0n);
  return <Card title="Daily coin issuance" detail="Actual gross credited coins by posting date · IST">
    <div className="ai-scroll">
      <div className="ai-reward-days" role="img" aria-label="Daily coin issuance chart">
        {days.map((d,i)=><div className="ai-slot" key={d.date} title={d.date+": "+formatCoins(d.coins)+" coins"}>
          <div className="ai-pair"><i style={{height:percentOf(coinUnits(d.coins),max)+"%"}}/></div>
          <small>{i%Math.max(1,Math.ceil(days.length/7))===0?d.date.slice(5):""}</small>
        </div>)}
      </div>
    </div>
    {!days.length&&<p className="ai-note">No elapsed time in this period.</p>}
    <details><summary>Daily values</summary><div className="ai-scroll"><table><thead><tr><th>Date</th><th>Coins</th><th>Transactions</th></tr></thead><tbody>{days.map(d=><tr key={d.date}><th>{d.date}</th><td>{formatCoins(d.coins)}</td><td>{number(d.transactions)}</td></tr>)}</tbody></table></div></details>
  </Card>;
}
export function Rewards({data}) {
  const previous=coinUnits(data.previousCoins), current=coinUnits(data.coins);
  const change=previous?volumeDelta(current,previous).text+" vs matched prior period":"No credited coins in matched prior period";
  return <>
    <div className="ai-stats">
      <Stat accent title="Coins issued" text={<Counter value={coinUnits(data.coins)} formatter={formatCoinUnits}/>} detail={change}/>
      <Stat title="Rewarded customers" value={data.customers} detail="Distinct customers receiving transaction rewards"/>
      <Stat title="Rewarded transactions" value={data.transactions} detail="Distinct source transactions"/>
      <Stat title="Average coins per transaction" text={data.averageCoins===null?"—":<Counter value={coinUnits(data.averageCoins)} formatter={formatCoinUnits}/>} detail="Per rewarded transaction"/>
    </div>
    <div className="ai-grid"><IssuanceTrend days={data.daily}/><Card title="Service-wise issuance" detail="Verified reward sources"><RewardBars rows={data.services}/></Card></div>
    <div className="ai-grid">
      <Card title="Top schemes by issuance" detail="Up to 10 schemes · immutable transaction scheme ID"><RewardBars rows={data.schemes.map(r=>({...r,name:"Scheme #"+r.name}))}/></Card>
      <Card title="Top coin earners" detail="Up to 10 accounts · credited coins, not wallet balances">
        <div className="ai-scroll"><table><thead><tr><th>Customer ID</th><th>Coins</th><th>Transactions</th></tr></thead><tbody>{data.topEarners.map(r=><tr key={r.name}><th>#{r.name}</th><td>{formatCoins(r.coins)}</td><td>{number(r.transactions)}</td></tr>)}</tbody></table></div>
        {!data.topEarners.length&&<p className="ai-note">No rewarded accounts.</p>}
      </Card>
    </div>
    <div className="ai-grid">
      <Card title="Reward penetration" detail="Successful Add Money and BBPS initiation cohort · reward credits posted by the cutoff">
        <strong className="ai-reward-rate">{percent(data.penetration.rate)}</strong>
        <p className="ai-note">{number(data.penetration.rewardedTransactions)} of {number(data.penetration.eligibleTransactions)} successful transactions received coins.</p>
      </Card>
      <Card title="Repeat activity" detail="Customers with at least two successful Add Money or BBPS transactions in the selected period">
        {[["Rewarded",data.repeat.rewarded],["Not rewarded",data.repeat.unrewarded]].map(([label,r])=><div key={label}><div className="ai-between"><span>{label}</span><b>{percent(r.rate)}</b></div><div className="ai-track"><div style={{width:(r.rate??0)+"%"}}/></div><small className="ai-note">{number(r.repeat)} of {number(r.customers)} customers</small></div>)}
        <small className="ai-note">Descriptive comparison only; does not establish that rewards caused repeat activity.</small>
      </Card>
    </div>
    <small className="ai-note">Gross issuance is not the outstanding balance or a monetary liability. Credits are counted on their posting date, even if the original transaction was initiated earlier.</small>
  </>;
}
