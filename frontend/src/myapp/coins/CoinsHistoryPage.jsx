import { useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, Coins, CreditCard, History, RefreshCw } from "lucide-react";
import api from "../../api/axios";
import { getSessionRevision, getSessionTag } from "../../api/sessionState.js";
import { useReadApi } from "../../hooks/useReadApi.js";
import { useAuth } from "../auth/useAuth.js";
import { formatCoins, formatMoney } from "../../components/workspace/format.js";
import Odometer from "../../components/common/Odometer.jsx";
import SeamlessBack from "../../layout/workspace/SeamlessBack.jsx";
import { customerPanelMotion } from "../dashboard/customerPageMotion.js";
import { reportDate } from "../reports/reportFormatting.js";
import { invoicePath } from "../services/add-money/payinInvoice.js";
import { bbpsInvoicePath } from "../services/bbps/bbpsPaymentView.js";
import { validateCoinsHistory } from "./coinsHistory.js";
import "./coinsHistory.css";

const statusLabels = { CREDITED: "Credited", CLAIMED: "Claimed", REVERSED: "Reversed" };

async function readCoinsHistory(before, signal) {
  const { data } = await api.get("/payments/coins/history", {
    params: { pageSize: 20, ...(before ? { before } : {}) },
    signal,
  });
  return validateCoinsHistory(data.data);
}

function HistoryRow({ row }) {
  const Icon = row.sourceType === "PAYIN" ? ArrowDownLeft : CreditCard;
  const path = row.sourceType === "PAYIN" ? invoicePath(row.requestId) : bbpsInvoicePath(row.requestId);
  const debit = row.entryType === "DEBIT";
  const [day, time] = reportDate(row.createdAt);
  return (
    <li className="pt-coins-row">
      <div className="pt-coins-source">
        <span className="pt-coins-source-icon"><Icon aria-hidden="true" /></span>
        <div>
          <Link to={path} className="pt-coins-receipt" aria-label={`View ${row.title} receipt ${row.requestId}`}>
            {row.title} <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
          <p>{day} · {time} IST</p>
        </div>
      </div>
      <dl className="pt-coins-amounts">
        <div><dt>Transaction</dt><dd>{formatMoney(row.amount)}</dd></div>
        <div><dt>Coins</dt><dd data-debit={debit}>{debit ? "−" : "+"}{formatCoins(row.coins)}</dd></div>
        <div><dt>Balance after</dt><dd>{formatCoins(row.balanceAfter)}</dd></div>
      </dl>
      <span className="pt-coins-status" data-status={row.status}>{statusLabels[row.status]}</span>
    </li>
  );
}

export function CoinsHistoryContent({ result, pageNumber = 1, onPrevious, onNext, onRefresh }) {
  const reduced = useReducedMotion();
  // If access is denied, useReadApi clears data. Other refresh failures retain
  // the last confirmed page, with a visible warning rather than a fake zero.
  const page = result.data;
  const balance = formatCoins(page?.totalCoinsBalance);
  return (
    <div className="ptg-dashboard ptg-refined-dashboard pt-coins-page">
      <motion.header className="ptg-dashboard-heading pt-coins-heading" {...customerPanelMotion(reduced)}>
        <div className="pt-coins-heading-main">
          <SeamlessBack to="/user/dashboard" label="Back to dashboard" />
          <div><h1>Coins History</h1><p>Track your Add Money and BBPS rewards.</p></div>
        </div>
        <button type="button" className="ptg-pill" onClick={onRefresh} disabled={result.fetching}>
          <RefreshCw size={16} aria-hidden="true" /> Refresh
        </button>
      </motion.header>
      {result.failed && (
        <p className="pt-coins-notice" role="alert">
          {page ? "Refresh failed. Showing last confirmed Coins history." : "Coins history is unavailable. Try refreshing."}
        </p>
      )}
      <motion.section className="ptg-panel pt-coins-balance" {...customerPanelMotion(reduced, 1)} aria-label="Coins balance">
        <span className="pt-coins-balance-icon"><Coins aria-hidden="true" /></span>
        <div>
          <h2>Total Coins Balance</h2>
          <strong className="pt-coins-balance-value">
            {page && balance.length <= 18 ? <Odometer value={balance} rollOnChange={!reduced} /> : balance}
          </strong>
          <p>Posted rewards, minus any reversals.</p>
        </div>
      </motion.section>
      <motion.section className="ptg-panel pt-coins-ledger" {...customerPanelMotion(reduced, 2)} aria-busy={result.fetching}>
        <header className="ptg-panel-head"><div><h2>Reward activity</h2><p>Newest first · IST</p></div></header>
        {page?.items.length ? (
          <ul className="pt-coins-list" aria-label="Reward activity">
            {page.items.map((row) => <HistoryRow key={row.id} row={row} />)}
          </ul>
        ) : (
          <div className="ptg-table-empty pt-coins-empty" role="status">
            <History aria-hidden="true" />
            <strong>{result.loading ? "Loading rewards…" : page ? "No rewards yet" : "Reward history unavailable"}</strong>
            {page && <span>Settled Add Money and BBPS rewards will appear here.</span>}
          </div>
        )}
        <footer className="pt-coins-pagination">
          <span>Page {pageNumber}{page ? ` · ${page.items.length} records` : ""}</span>
          <div>
            <button type="button" className="ptg-pill" onClick={onPrevious} disabled={pageNumber === 1 || result.fetching}>
              <ChevronLeft size={16} aria-hidden="true" /> Previous
            </button>
            <button type="button" className="ptg-pill" onClick={onNext} disabled={!page?.nextCursor || result.fetching || result.failed}>
              Next <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        </footer>
      </motion.section>
    </div>
  );
}

function CoinsHistory({ session }) {
  const [cursors, setCursors] = useState([null]);
  const before = cursors.at(-1);
  const result = useReadApi({
    key: ["coins-history", session, before],
    load: ({ signal }) => readCoinsHistory(before, signal),
  });
  return (
    <CoinsHistoryContent
      result={result}
      pageNumber={cursors.length}
      onRefresh={() => cursors.length === 1 ? result.refresh() : setCursors([null])}
      onPrevious={() => setCursors((old) => old.length > 1 ? old.slice(0, -1) : old)}
      onNext={() => setCursors((old) => {
        const next = result.data?.nextCursor;
        return next && !old.includes(next) ? [...old, next] : old;
      })}
    />
  );
}

export default function CoinsHistoryPage() {
  const kyc = useOutletContext();
  const { sessionTag } = useAuth();
  if (kyc?.loading) return <section className="ptg-panel" role="status">Verifying account access…</section>;
  if (kyc?.failed || kyc?.data?.view !== "approved" || !sessionTag || getSessionTag() !== sessionTag) {
    return (
      <section className="ptg-panel">
        <h1>Coins History</h1>
        <p>{kyc?.failed ? "Could not confirm verification status." : "An approved customer account is required to view rewards."}</p>
        {kyc?.failed ? <button className="ptg-pill" type="button" onClick={kyc.refresh}>Retry</button> : <Link className="ptg-pill" to="/kyc">View KYC</Link>}
      </section>
    );
  }
  const session = `${sessionTag}:${getSessionRevision()}`;
  return <CoinsHistory key={session} session={session} />;
}
