import { useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { customerPanelMotion } from "../dashboard/customerPageMotion.js";
import { Link } from "react-router-dom";
import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Coins, History, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useReadApi } from "../../hooks/useReadApi.js";
import { useCustomerServices } from "../services/useCustomerServices.js";
import WorkspaceDialog from "../../layout/workspace/WorkspaceDialog.jsx";
import Odometer from "../../components/common/Odometer.jsx";
import { formatMoney } from "../../components/workspace/format.js";
import CustomerWalletCard from "./CustomerWalletCard.jsx";
import { getCustomerActivity } from "./walletApi.js";
import { emptyFilters, formatWalletCoins, mapWalletStatement, movementInvoice, sourceLabels, statementTime, walletMovement } from "./walletStatement.js";
import "./walletStatement.css";

const money = value => formatMoney(value) ?? "—";
const directions = [["", "All"], ["in", "Money In"], ["out", "Money Out"]];

export function WalletStatementTable({ page, onView, filtered }) {
  return (
    <div className="ptg-table-scroll pt-fin-table pt-wallet-table">
      <table>
        <thead><tr>{["Date & time (IST)", "Activity", "Amount", "Balance after", "Details"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>
          {page.items.map(row => {
            const movement = walletMovement(row);
            const Icon = movement.direction === "in" ? ArrowDownLeft : movement.direction === "out" ? ArrowUpRight : ArrowLeftRight;
            return (
              <tr key={row.id}>
                <td>{statementTime(row.createdAt)}</td>
                <td><div className="pt-wallet-activity">
                  <span className="pt-wallet-movement-icon" data-direction={movement.direction}><Icon size={17} aria-hidden="true" /></span>
                  <strong>{movement.label}</strong>
                </div></td>
                <td className="pt-fin-number pt-wallet-amount" data-direction={movement.direction}>{movement.formatted}</td>
                <td className="pt-fin-number">{money(row.balanceAfter)}</td>
                <td><button type="button" className="ptg-pill" onClick={() => onView(row.id)} aria-label={`View wallet entry ${row.id}`}>View <ArrowUpRight size={14} aria-hidden="true" /></button></td>
              </tr>
            );
          })}
          {!page.items.length && <tr><td colSpan={5} className="pt-fin-empty">
            <History size={25} aria-hidden="true" /><strong>{filtered ? "No matching wallet entries" : "No wallet entries yet"}</strong>
            <span>{filtered ? "Try changing the filters." : "Your recorded wallet movements will appear here."}</span>
          </td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function WalletStatementDetails({ row }) {
  const movement = walletMovement(row);
  const invoice = movementInvoice(row);
  const fields = [
    ["Activity", movement.label], ["Date & time (IST)", statementTime(row.createdAt)],
    ["Entry type", row.entryType], ["Wallet entry ID", row.id],
    ["Balance before", money(row.balanceBefore)], ["Balance after", money(row.balanceAfter)],
    ["Recorded amount", money(row.amount)],
    ...(row.transactionReference ? [["Transaction reference", row.transactionReference]] : []),
  ];
  return (
    <div className="pt-wallet-details">
      <div className="pt-wallet-detail-amount">
        <span>Wallet movement</span>
        <strong className="pt-wallet-amount" data-direction={movement.direction}>{movement.formatted}</strong>
      </div>
      <dl>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}</dl>
      <div className="pt-wallet-detail-actions">
        <Link className="ptg-pill" to="/user/reports">Reports <ArrowUpRight size={14} aria-hidden="true" /></Link>
        {invoice && <Link className="ptg-pill" to={invoice}>View transaction <ArrowUpRight size={14} aria-hidden="true" /></Link>}
      </div>
    </div>
  );
}

export default function WalletStatementPage({ summary, session }) {
  const reduced = useReducedMotion();
  const [filters, setFilters] = useState(emptyFilters);
  const [draft, setDraft] = useState(emptyFilters);
  const [cursors, setCursors] = useState([undefined]);
  const [selectedId, setSelectedId] = useState(null);
  const before = cursors.at(-1);
  const result = useReadApi({
    cacheMs: 10000,
    reuseInFlight: true,
    key: ["wallet-statement", session, filters, before],
    load: async ({ signal }) => mapWalletStatement(await getCustomerActivity("ledger", before, signal, filters)),
  });
  const data = summary.data;
  const restricted = [401, 403].includes(result.error?.response?.status) || [401, 403].includes(summary.error?.response?.status);
  const available = useCustomerServices(!restricted);
  const page = restricted ? undefined : result.data;
  const selected = page?.items.find(row => row.id === selectedId);
  const fetching = summary.fetching || result.fetching;
  const reversedDates = Boolean(draft.from && draft.to && draft.from > draft.to);
  const filtered = Object.values(filters).some(Boolean);
  function apply(next) {
    setFilters(next);
    setCursors([undefined]);
    setSelectedId(null);
  }
  function refresh() {
    setSelectedId(null);
    void summary.refresh();
    void result.refresh();
  }
  function changePage(next) {
    setSelectedId(null);
    setCursors(next);
  }
  return (
    <div className="pt-fin-page ptg-refined-dashboard pt-wallet-page">
      <motion.header className="pt-fin-page-head ptg-dashboard-heading" {...customerPanelMotion(reduced)}>
        <div><h1>Wallet</h1><p>Manage your balance and view your wallet statement.</p></div>
        <div className="pt-fin-actions ptg-dashboard-refresh">
          {summary.updatedAt && !restricted && <span>Balance confirmed {statementTime(summary.updatedAt)} IST</span>}
          <button type="button" className="ptg-pill" onClick={refresh} disabled={fetching}><RefreshCw size={16} aria-hidden="true" /> Refresh</button>
        </div>
      </motion.header>
      {restricted ? <div className="pt-fin-note" role="status">Wallet access could not be confirmed. Retry after verifying your account.</div> : <>
        {summary.failed && <div className="pt-fin-note" role="status">{data ? "Balance refresh failed. Showing the last confirmed balance." : "Could not load your balances. Use Refresh to retry."}</div>}
        <div className="pt-wallet-metrics">
          <CustomerWalletCard balance={data?.balance} settlementBalance={data?.settlementBalance} available={available} approved loading={summary.loading} />
          <motion.section className="ptg-panel pt-wallet-coins" {...customerPanelMotion(reduced, 2)}>
            <div className="pt-wallet-coins-heading"><h2>Total Coins Earned</h2><span className="ptg-dashboard-metric-icon"><Coins size={21} aria-hidden="true" /></span></div>
            <strong className="pt-fin-value">{data?.coinsCredited == null ? "—" : <Odometer value={formatWalletCoins(data.coinsCredited)} rollOnChange />}</strong>
            <p>Lifetime coins credited</p>
          </motion.section>
        </div>
        <motion.section className="ptg-panel pt-fin-history" aria-busy={result.fetching} {...customerPanelMotion(reduced, 3)}>
          <div className="pt-fin-section-head"><div><h2>Wallet Statement</h2><p>Posted main-wallet movements · newest first</p></div><Link className="ptg-pill" to="/user/reports">Reports <ArrowUpRight size={15} aria-hidden="true" /></Link></div>
          <div className="pt-wallet-filter-row">
            <div className="pt-fin-tabs" role="group" aria-label="Money direction">
              {directions.map(([value,label]) => <button type="button" key={label} aria-pressed={filters.direction === value} onClick={() => {
                if (filters.direction !== value) { setDraft(old => ({ ...old, direction: value })); apply({ ...filters, direction: value }); }
              }}>{label}</button>)}
            </div>
            <form className="pt-wallet-filters" onSubmit={event => { event.preventDefault(); if (!reversedDates) apply({ ...draft, direction: filters.direction }); }}>
              <label>From (IST)<input type="date" value={draft.from} max={draft.to || undefined} onChange={event => setDraft(old => ({ ...old, from: event.target.value }))} /></label>
              <label>To (IST)<input type="date" value={draft.to} min={draft.from || undefined} onChange={event => setDraft(old => ({ ...old, to: event.target.value }))} /></label>
              <label>Service<select value={draft.source} onChange={event => setDraft(old => ({ ...old, source: event.target.value }))}><option value="">All services</option>{Object.entries(sourceLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <div className="pt-wallet-filter-actions">
                <button className="ptg-pill pt-fin-primary" type="submit" disabled={reversedDates}>Apply</button>
                <button type="button" className="ptg-pill" onClick={() => { setDraft(emptyFilters); apply(emptyFilters); }}>Reset</button>
              </div>
            </form>
          </div>
          {reversedDates && <p role="alert" className="pt-fin-note">From date must be on or before To date.</p>}
          {result.failed && <p className="pt-fin-note" role="status">{page ? "Refresh failed. Showing the last confirmed statement." : "Could not load wallet entries. Use Refresh to retry."}</p>}
          {page ? <WalletStatementTable page={page} onView={setSelectedId} filtered={filtered} /> : result.loading && <div className="pt-fin-table-skeleton" role="status"><span className="ptg-sr">Loading wallet statement</span>{Array.from({ length: 5 }, (_, i) => <div key={i} className="pt-fin-skeleton" aria-hidden="true" />)}</div>}
          <div className="pt-fin-pagination">
            <span>Page {cursors.length}{page ? ` · ${page.items.length} entries` : ""}</span>
            <div>
              <button type="button" className="ptg-pill" disabled={cursors.length === 1 || result.fetching} onClick={() => changePage(cursors.slice(0, -1))}><ChevronLeft size={16} aria-hidden="true" /> Previous</button>
              <button type="button" className="ptg-pill" disabled={!page?.nextCursor || result.fetching || result.failed} onClick={() => changePage([...cursors, page.nextCursor])}>Next <ChevronRight size={16} aria-hidden="true" /></button>
            </div>
          </div>
        </motion.section>
        {selected && <WorkspaceDialog title="Wallet entry details" close={() => setSelectedId(null)}><WalletStatementDetails row={selected} /></WorkspaceDialog>}
      </>}
    </div>
  );
}
