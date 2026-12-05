import { useState } from "react";
import { BarChart3, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, CircleDollarSign, Clock3, Download, Search, Wallet, X } from "lucide-react";
import "./adminReports.css";

const reportTypes = [
  { label: "All Reports", path: "/admin/reports", key: "all" },
  { label: "PG Reports", path: "/admin/reports/pg", key: "pg" },
  { label: "Payout Reports", path: "/admin/reports/payout", key: "payout" },
  { label: "BBPS Reports", path: "/admin/reports/bbps", key: "bbps" },
  { label: "Offline Credit Card Report", path: "/admin/reports/offline-credit-card", key: "offline" },
];
const metrics = [
  { label: "Total Transactions", icon: Wallet },
  { label: "Successful", icon: Check, tone: "success" },
  { label: "Failed", icon: X, tone: "danger" },
  { label: "Pending", icon: Clock3, tone: "warning" },
  { label: "Total Transaction Value", icon: CircleDollarSign, tone: "value" },
];
const filters = ["Report Type", "Transaction Status", "Payment Method"];
const dateRanges = ["Last 7 Days", "Today", "Yesterday", "Last 30 Days", "This Month", "Custom Range"];
const columns = ["Txn ID", "Date & Time", "Report Type", "Customer", "Amount", "Status", "Payment Method", "Reference No.", "Actions"];

export default function AdminReportsPage({ report = "all" }) {
  const [statsRange, setStatsRange] = useState("Last 7 Days");
  const [chartRange, setChartRange] = useState("Last 7 Days");
  const [range, setRange] = useState("20 Nov 2026 – 26 Nov 2026");
  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = useState("10");
  const [page, setPage] = useState(1);
  const [filterValues, setFilterValues] = useState(["All Reports", "All Status", "All Methods"]);
  const current = reportTypes.find(item => item.key === report) || reportTypes[0];
  const title = current.label;
  const isAll = report === "all";
  const visibleMetrics = isAll ? metrics : metrics;
  const heading = isAll ? "Combined view of PG, Payout, BBPS and Offline Credit Card transactions" : `${title} transaction summary and records`;
  return <main className="pt-reports">
    <div className="pt-report-heading">
      <div className="pt-report-title"><span className="pt-title-icon"><BarChart3 size={25}/></span><div><div className="pt-breadcrumb">‹　Reports</div><h1>{title}</h1><p>{heading}</p></div></div>
      <button className="pt-export" type="button" disabled title="Export will be available when the reporting API is connected"><Download size={17}/> Export <ChevronDown size={15}/></button>
    </div>
    <section className="pt-stats-control"><strong>Stats For</strong><label className="pt-select"><CalendarDays size={16}/><select value={statsRange} onChange={e=>setStatsRange(e.target.value)}>{dateRanges.map(v=><option key={v}>{v}</option>)}</select><ChevronDown size={15}/></label><span>ⓘ Applies to all summary cards ({visibleMetrics.map(m=>m.label).join(", ")})</span></section>
    <section className="pt-metrics">{visibleMetrics.map(({label,icon:Icon,tone})=><article className={`pt-metric ${tone||""}`} key={label}><span className="pt-metric-icon"><Icon size={23}/></span><div><small>{label}</small><strong>—</strong><p>Data unavailable</p></div></article>)}</section>
    <section className="pt-charts">
      <article className="pt-panel pt-trend"><header><h2>Transaction Trend</h2><select value={chartRange} onChange={e=>setChartRange(e.target.value)}>{dateRanges.slice(0,5).map(v=><option key={v}>{v}</option>)}</select></header><div className="pt-chart-empty"><BarChart3 size={28}/><span>Trend data will appear when the report data source is connected.</span></div></article>
      <article className="pt-panel pt-breakdown"><header><h2>Transactions by Report Type</h2></header><div className="pt-chart-empty"><BarChart3 size={28}/><span>Report breakdown will appear when report data is connected.</span></div></article>
    </section>
    <section className="pt-filters">
      <label className="pt-search"><Search size={18}/><input value={search} onChange={e=>{setSearch(e.target.value);setPage(1)}} placeholder="Search by Txn ID, Customer ID, Ref. No..."/></label>
      {filters.map((label,i)=><label className="pt-filter" key={label}><span>{label}</span><select value={filterValues[i]} onChange={e=>setFilterValues(old=>old.map((v,j)=>j===i?e.target.value:v))}>{(i===0?["All Reports","PG","Payout","BBPS","Offline Credit Card"]:i===1?["All Status","Success","Failed","Pending"]:["All Methods","UPI","Bank Transfer","BBPS","Credit Card (Offline)"]).map(v=><option key={v}>{v}</option>)}</select></label>)}
      <label className="pt-date"><CalendarDays size={17}/><input aria-label="Date range" value={range} onChange={e=>setRange(e.target.value)}/><ChevronDown size={15}/></label>
    </section>
    <section className="pt-table-wrap"><table className="pt-table"><thead><tr>{columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody><tr><td colSpan={9}><div className="pt-no-data">No report records are available from the connected project data sources.</div></td></tr></tbody></table></section>
    <footer className="pt-pagination"><span>Showing 0 transactions</span><div><label>Rows per page <select value={pageSize} onChange={e=>{setPageSize(e.target.value);setPage(1)}}>{["10","25","50","100"].map(v=><option key={v}>{v}</option>)}</select></label><button disabled aria-label="Previous page"><ChevronLeft/></button><button className="selected">{page}</button><button disabled aria-label="Next page"><ChevronRight/></button></div></footer>
  </main>;
}
