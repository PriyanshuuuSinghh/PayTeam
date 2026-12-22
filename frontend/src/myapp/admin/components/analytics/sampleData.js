import { analyticsGateways, selectedGateway } from "./gatewayScope.js";
// Local, deterministic demo fixtures. Never sent to an API or persisted.
// Every date represents a simulated full day, including today.
const DAY = 86400000, OFFSET = 19800000;
const services = ["Add Money", "BBPS", "DMT Payouts"];
const counts = ["attempts","successful","failed","refunded","reversed","cancelled","unresolved","reconciliationRequired"];
const date = day => new Date(day*DAY).toISOString().slice(0,10);
const index = value => Date.parse(value+"T00:00:00Z")/DAY;
const total = (rows,key) => rows.reduce((n,r)=>n+BigInt(r[key]),0n).toString();
const rate = (n,d) => d ? Math.round(n/d*10000)/100 : null;
const successRate = m => rate(m.successful,m.successful+m.failed+m.refunded+m.reversed);
const pattern = [6,4,3,3,4,7,13,24,37,48,55,49,53,44,40,46,58,67,77,63,51,36,22,12];
const vary = (day,h,s) => ((day*13+h*11+s*7)%17+17)%17;

function rangeWindow(range) {
  const first=index(range.startDate), last=index(range.endDate);
  if(!Number.isInteger(first)||!Number.isInteger(last)||last<first||last-first>=31) throw new Error("Invalid sample date range");
  const length=last-first+1, start=(first*DAY-OFFSET)/1000, end=start+length*86400;
  return {first,last,length,window:{...range,timezone:"Asia/Kolkata",start,end,previousStart:start-length*86400,previousEnd:start},asOf:new Date(end*1000-1).toISOString()};
}
function hourMetric(day,h,s) {
  const attempts=Math.max(1,Math.round(pattern[h]*[1,.68,.35][s]*(.8+vary(day,h,s)/35)));
  const failed=Math.floor(attempts*.035), unresolved=Math.floor(attempts*.055);
  const refunded=s===1?Math.floor(attempts*.025):0;
  const reversed=s===0?Math.floor(attempts*.035):0;
  const cancelled=s===2?Math.floor(attempts*.045):0;
  const successful=attempts-failed-unresolved-refunded-reversed-cancelled;
  const average=[145000,82000,237000][s]+vary(day,h,s)*3500;
  const m={attempts,successful,failed,refunded,reversed,cancelled,unresolved,reconciliationRequired:Math.floor(unresolved/2),
    successfulPrincipalPaise:String(successful*average),volumePaise:String(attempts*(average+400))};
  return {...m,successRate:successRate(m)};
}
function sumMetrics(rows) {
  const m=Object.fromEntries(counts.map(k=>[k,rows.reduce((n,r)=>n+r[k],0)]));
  return {...m,successfulPrincipalPaise:total(rows,"successfulPrincipalPaise"),volumePaise:total(rows,"volumePaise"),successRate:successRate(m)};
}
// Partition total sample values across PGs without losing a transaction or paise.
const weights=[23,17,19,34,7];
function allocate(value, shares) {
  const n=BigInt(value), w=shares.map(BigInt), denominator=w.reduce((a,b)=>a+b,0n);
  if(!denominator)return w.map(()=>0n);
  const parts=w.map(x=>n*x/denominator);
  const remainder=Number(n-parts.reduce((a,b)=>a+b,0n));
  const order=w.map((x,i)=>({i,rem:n*x%denominator})).sort((a,b)=>a.rem>b.rem?-1:a.rem<b.rem?1:a.i-b.i);
  for(let i=0;i<remainder;i++)parts[order[i].i]++;
  return parts;
}
function gatewayHour(day,h) {
  const m=hourMetric(day,h,0);
  const outcomeKeys=counts.filter(k=>k!=="attempts"&&k!=="reconciliationRequired");
  const outcomes=Object.fromEntries(outcomeKeys.map(key=>[key,allocate(m[key],key==="successful"?weights:weights.map((w,i)=>w+vary(day,h,i)))]));
  const flagged=allocate(m.reconciliationRequired,outcomes.unresolved);
  const attempts=weights.map((_,i)=>outcomeKeys.reduce((n,k)=>n+outcomes[k][i],0n));
  const successfulAmount=allocate(m.successfulPrincipalPaise,outcomes.successful);
  const volume=allocate(m.volumePaise,attempts);
  return weights.map((_,i)=>{
    const row={...Object.fromEntries(outcomeKeys.map(k=>[k,Number(outcomes[k][i])])),attempts:Number(attempts[i]),reconciliationRequired:Number(flagged[i]),successfulPrincipalPaise:String(successfulAmount[i]),volumePaise:String(volume[i])};
    return {...row,successRate:successRate(row)};
  });
}
const hours = day => pattern.map((_,h)=>services.map((_,s)=>hourMetric(day,h,s)));
const dayMetrics = day => hours(day).flat();
const gatewayHours=day=>pattern.map((_,h)=>gatewayHour(day,h));
function activity(r,gateway=null) {
  const {first,length}=r;
  const selected=analyticsGateways.indexOf(gateway);
  const allCurrent=Array.from({length},(_,i)=>gatewayHours(first+i));
  const allPrevious=Array.from({length},(_,i)=>gatewayHours(first-length+i));
  const current=selected<0?Array.from({length},(_,i)=>hours(first+i)):allCurrent.map(d=>d.map(h=>[h[selected]]));
  const previous=selected<0?Array.from({length},(_,i)=>hours(first-length+i)):allPrevious.map(d=>d.map(h=>[h[selected]]));
  const combine=days=>sumMetrics(days.flat(2));
  const totals={current:combine(current),previous:combine(previous)};
  const rows=(gateway?["Add Money"]:services).map((name,s)=>({name,current:sumMetrics(current.flat().map(h=>h[s])),previous:sumMetrics(previous.flat().map(h=>h[s]))}));
  const gateways=analyticsGateways.flatMap((name,i)=>gateway&&gateway!==name?[]:[{name,current:sumMetrics(allCurrent.flat().map(h=>h[i])),previous:sumMetrics(allPrevious.flat().map(h=>h[i]))}]);
  const hourly=length===1;
  const buckets=(hourly?current[0]:current).map((v,i)=>({current:sumMetrics(v.flat()),previous:sumMetrics((hourly?previous[0][i]:previous[i]).flat())}));
  const heatmap=Array.from({length:7},()=>Array(24).fill(null));
  current.forEach((day,i)=>day.forEach((h,j)=>{
    const weekday=(new Date((first+i)*DAY).getUTCDay()+6)%7;
    heatmap[weekday][j]=(heatmap[weekday][j]??0)+sumMetrics(h).attempts;
  }));
  const top=rows.reduce((a,b)=>BigInt(a.current.successfulPrincipalPaise)>BigInt(b.current.successfulPrincipalPaise)?a:b);
  const peak=Array.from({length:24},(_,h)=>current.reduce((n,d)=>n+sumMetrics(d[h]).attempts,0));
  const busiest=peak.indexOf(Math.max(...peak));
  return {totals,services:rows,gateways,trend:{unit:hourly?"hour":"day",buckets},heatmap,insights:[
    {type:"positive",title:top.name+" leads transaction volume",detail:Math.round(Number(top.current.successfulPrincipalPaise)/Number(totals.current.successfulPrincipalPaise)*100)+"% of successful transaction amount comes from this service."},
    {type:"watch",title:"Transactions requiring review",detail:totals.current.reconciliationRequired+" transactions are flagged for reconciliation in this sample period."},
    {type:"neutral",title:"Busiest hour",detail:String(busiest).padStart(2,"0")+":00 IST · "+peak[busiest]+" transactions."},
  ]};
}
function payments(a) {
  const m=a.services[0].current, flagged=m.reconciliationRequired;
  const gateways=a.gateways.map(({name,current:g})=>({...g,name,flagged:g.reconciliationRequired,medianSeconds:g.successful?1.7+analyticsGateways.indexOf(name)*.35:null,latencyCount:g.successful+g.failed+g.reversed}));
  const ordered=m.attempts-Math.floor(m.failed/2),verified=m.successful+m.reversed;
  return {totals:{...m,flagged},successRate:m.successRate,gateways,
    funnel:[{name:"Initiated",count:m.attempts},{name:"Provider order recorded",count:ordered},{name:"Success event verified",count:verified},{name:"Wallet credit recorded",count:Math.floor(verified*.97)}],
    failures:[{name:"Initiation rejected",count:Math.floor(m.failed/2)},{name:"Provider payment failed",count:Math.floor(m.failed/3)},{name:"Other / unavailable reason",count:m.failed-Math.floor(m.failed/2)-Math.floor(m.failed/3)}]};
}
const coins = n => String(n)+".000000";
const rewardRow=(m)=>{const transactions=Math.floor(m.successful*.76);return {coins:coins(transactions*5),transactions,customers:Math.floor(transactions*.65)};};
function rewards(r,a) {
  const eligible=a.services.slice(0,2).reduce((n,s)=>n+s.current.successful,0);
  const serviceRows=a.services.slice(0,2).map(s=>{
    const rows=Array.from({length:r.length},(_,i)=>rewardRow(sumMetrics(hours(r.first+i).map(h=>h[services.indexOf(s.name)]))));
    const transactions=rows.reduce((n,x)=>n+x.transactions,0);
    return {name:s.name,transactions,customers:Math.floor(transactions*.65),coins:coins(transactions*5)};
  });
  const daily=Array.from({length:r.length},(_,i)=>{
    const m=hours(r.first+i);
    const transactions=[0,1].reduce((n,s)=>n+rewardRow(sumMetrics(m.map(h=>h[s]))).transactions,0);
    return {date:date(r.first+i),transactions,customers:Math.floor(transactions*.65),coins:coins(transactions*5)};
  });
  const transactions=daily.reduce((n,d)=>n+d.transactions,0),customers=Math.floor(transactions*.58);
  const prior=Array.from({length:r.length},(_,i)=>hours(r.first-r.length+i)).reduce((n,d)=>n+[0,1].reduce((x,s)=>x+rewardRow(sumMetrics(d.map(h=>h[s]))).transactions,0),0);
  const schemeTx=Math.floor(transactions*.6);
  const repeat=(customers,share)=>{const n=Math.floor(customers*share);return {customers,repeat:n,rate:rate(n,customers)};};
  return {coins:coins(transactions*5),customers,transactions,previousCoins:coins(prior*5),averageCoins:coins(5),daily,services:serviceRows,
    schemes:[{name:"1",coins:coins(schemeTx*5),transactions:schemeTx,customers:Math.floor(schemeTx*.6)},{name:"2",coins:coins((transactions-schemeTx)*5),transactions:transactions-schemeTx,customers:Math.floor((transactions-schemeTx)*.6)}],topEarners:[],
    penetration:{eligibleTransactions:eligible,rewardedTransactions:transactions,rate:rate(transactions,eligible)},repeat:{rewarded:repeat(customers,.62),unrewarded:repeat(Math.floor(customers*.28),.38)}};
}
function growth(r) {
  const registrations=d=>38+vary(d,6,0)*3+vary(d,11,1);
  const days=Array.from({length:r.length},(_,i)=>({date:date(r.first+i),current:registrations(r.first+i),previous:registrations(r.first-r.length+i)}));
  const registered=days.reduce((n,d)=>n+d.current,0),submitted=Math.floor(registered*.82),approved=Math.floor(submitted*.86);
  return {days,previousRegistrations:days.reduce((n,d)=>n+d.previous,0),funnel:{registered,submitted,approved,firstPayment:Math.floor(approved*.8)}};
}
function settlements(r,gateway) {
  const i=analyticsGateways.indexOf(gateway);
  const daily=Array.from({length:r.length},(_,d)=>{
    const day=r.first+d;
    const totalPosted=BigInt(sumMetrics(hours(day).map(h=>h[0])).successfulPrincipalPaise)*92n/100n;
    const shares=analyticsGateways.map((_,g)=>sumMetrics(gatewayHours(day).map(h=>h[g])).successfulPrincipalPaise);
    return {date:date(day),amountPaise:String(i<0?totalPosted:allocate(totalPosted,shares)[i])};
  });
  const buckets=[{name:"Under 6 hours",count:84,amountPaise:"12640000"},{name:"6–24 hours",count:31,amountPaise:"4810000"},{name:"24–48 hours",count:9,amountPaise:"1470000"},{name:"Over 48 hours",count:3,amountPaise:"580000"}].map(b=>{
    if(i<0)return b;
    const parts=allocate(b.count,weights);
    return {...b,count:Number(parts[i]),amountPaise:String(allocate(b.amountPaise,parts)[i])};
  });
  return {daily,postedPrincipalPaise:total(daily,"amountPaise"),buckets,awaitingPrincipalPaise:total(buckets,"amountPaise"),awaitingCount:buckets.reduce((n,b)=>n+b.count,0),aged24hPrincipalPaise:total(buckets.slice(2),"amountPaise"),reconciliationCount:i<0?5:Number(allocate(5,weights)[i]),unclassifiedCount:i<0?2:Number(allocate(2,weights)[i])};
}
export function sampleAnalytics(view,range,gateway=null) {
  gateway=selectedGateway(view,gateway);
  const r=rangeWindow(range), base={view,gateway,window:r.window,asOf:r.asOf};
  if(view==="growth")return {...base,...growth(r)};
  if(view==="settlements")return {...base,...settlements(r,gateway)};
  const a=activity(r,gateway);
  if(view==="rewards")return {...base,...rewards(r,a)};
  if(view==="transactions"||view==="overview")return {...base,...a,paymentDetails:payments(a)};
  throw new Error("Unknown sample analytics view");
}
export function sampleDashboard(range) {
  const r=rangeWindow(range),a=activity(r),m=a.totals.current;
  const trendStart=r.length===1?r.first-6:r.first;
  const trend=Array.from({length:r.last-trendStart+1},(_,i)=>{
    const {successfulPrincipalPaise,attempts}=sumMetrics(dayMetrics(trendStart+i));
    return {date:date(trendStart+i),successfulPrincipalPaise,attempts,partial:false};
  });
  const {coins:issued,customers,transactions}=rewards(r,a);
  return {window:r.window,customers:{total:12480,active:11760},kyc:{pending:46,underReview:19},
    transactions:{...m,total:m.attempts,failedPayments:m.failed+m.refunded,currency:"INR",previousPrincipalPaise:a.totals.previous.successfulPrincipalPaise,services:a.services.map(s=>({...s.current,service:s.name,total:s.current.attempts}))},
    rewards:{coins:issued,customers,transactions},trend};
}
