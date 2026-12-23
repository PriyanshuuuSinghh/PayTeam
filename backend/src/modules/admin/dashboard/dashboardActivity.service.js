import { withReportingSnapshot } from "../reporting/readSnapshot.js";
import pool from "../../../config/db.js";
import { dashboardQueryParts } from "./dashboard.service.js";
import { transactionCohort, bounds, utcEpoch } from "../analytics/intelligence/cohort.js";
import { reportingWindow, DAY, OFFSET, sqlTime } from "../analytics/intelligence/window.js";
import { emptyMetric, addMetric, count, paise } from "../analytics/intelligence/metrics.js";
import { readRewards } from "../analytics/intelligence/rewards.js";

const names = ["Add Money", "BBPS", "DMT Payouts"];
const metric = () => ({ ...emptyMetric(), volumePaise:"0" });
const add = (target,row)=>{
  addMetric(target,row);
  target.volumePaise=(paise(target.volumePaise)+paise(row.attempted)).toString();
};
const dayDate = epoch => new Date((epoch+OFFSET)*1000).toISOString().slice(0,10);

export function summarizeDashboardActivity(rows,w,chartStart) {
  if (!rows.length) throw new Error("Missing dashboard metadata");
  const {total,active,pending,under_review}=rows[0];
  const selected=metric();
  const services=new Map(names.map(name=>[name,metric()]));
  const trend=Array.from({length:Math.ceil((w.cutoff-chartStart)/DAY)},(_,i)=>({
    date:dayDate(chartStart+i*DAY), ...metric(),
  }));
  let prior=0n;
  for(const row of rows) {
    if(row.service===null || row.service===undefined) continue;
    const epoch=Number(row.day_index)*DAY-OFFSET;
    const service=services.get(row.service);
    if(!service) throw new Error("Unknown service");
    if(epoch>=w.start && epoch<w.cutoff) {add(selected,row);add(service,row);}
    const bucket=trend[Math.floor((epoch-chartStart)/DAY)];
    if(bucket) add(bucket,row);
    prior+=paise(row.prior_principal);
  }
  const serviceRows=[...services].map(([service,m])=>({
    ...m,service,total:m.attempts,
  }));
  return {
    window:{start:w.start,end:w.cutoff,startDate:w.startDate,endDate:w.endDate,timezone:w.timezone},
    customers:{total:count(total),active:count(active)},
    kyc:{pending:count(pending),underReview:count(under_review)},
    transactions:{
      ...selected,total:selected.attempts,failedPayments:selected.failed+selected.refunded,
      currency:"INR",services:serviceRows, previousPrincipalPaise:prior.toString(),
    },
    trend:trend.map(({date,successfulPrincipalPaise,attempts})=>({date,successfulPrincipalPaise,attempts,partial:date===w.endDate&&w.cutoff<w.end})),
  };
}

export async function getDashboardActivity(query={}, {db=pool,now=Date.now()/1000}={}) {
  // The reporting window validates the inclusive date range and bounds it to
  // 31 days. The trend is seven days for a one-day selection, otherwise the
  // selection itself. The comparison uses equal elapsed periods.
  const w=reportingWindow(query,now);
  const chartStart=w.end-w.start===DAY ? w.start-6*DAY : w.start;
  const scanStart=Math.min(chartStart,w.previousStart);
  const customers=dashboardQueryParts.find(p=>p.key==="customers").sql;
  const kyc=dashboardQueryParts.find(p=>p.key==="kyc").sql;
  return withReportingSnapshot(db, async connection => {
    const activity = await connection.execute(`WITH cohort AS (${transactionCohort(bounds)}),
      grouped AS (
        SELECT service,outcome,FLOOR((${utcEpoch("initiated")}+19800)/86400) AS day_index,
          COUNT(*) AS attempts,SUM(flagged) AS flagged,
          CAST(COALESCE(SUM(CASE WHEN outcome='successful' THEN principal ELSE 0 END),0) AS CHAR) AS principal,
          CAST(COALESCE(SUM(attempted),0) AS CHAR) AS attempted,
          CAST(COALESCE(SUM(CASE WHEN initiated>=? AND initiated<? AND outcome='successful' THEN principal ELSE 0 END),0) AS CHAR) AS prior_principal
        FROM cohort GROUP BY service,outcome,day_index
      )
      SELECT customers.*,kyc.*,grouped.* FROM (${customers}) customers CROSS JOIN (${kyc}) kyc
        LEFT JOIN grouped ON 1=1`,
      [...Array.from({length:3},()=>[sqlTime(scanStart),sqlTime(w.cutoff)]).flat(),sqlTime(w.previousStart),sqlTime(w.previousCutoff)]);
    const rewards = await readRewards(connection,w,{summaryOnly:true});
    return {...summarizeDashboardActivity(activity[0],w,chartStart),rewards};
  });
}
