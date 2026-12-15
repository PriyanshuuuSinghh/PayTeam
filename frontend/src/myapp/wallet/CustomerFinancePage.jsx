import { useMemo, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  Clock,
  Gift,
  Wallet,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  IndianRupee,
  History,
} from "lucide-react";
import { useAuth } from "../auth/useAuth.js";
import { useReadApi } from "../../hooks/useReadApi.js";
import { getSessionTag, getSessionRevision } from "../../api/sessionState";
import { getDashboardOverview } from "../dashboard/dashboardApi.js";
import { getCustomerActivity } from "./walletApi.js";
import { mapDashboardOverview } from "../dashboard/dashboardOverview";
import {
  gatewayName,
  invoiceStatus,
  invoiceSettlement,
  invoicePath,
  invoiceMoney,
} from "../services/add-money/payinInvoice";
import { dmtInvoicePath } from "../services/payout/dmtInvoice";
import "./customerFinance.css";

const addMoney = "/user/payments/add-money";
const payout = "/user/payments/dmt";
const transactions = "/user/transactions";
const labels = {
  payin: "Add Money",
  payout: "Payout",
  verification: "Bank verification",
  other: "Wallet entry",
};
const dateFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  dateStyle: "medium",
  timeStyle: "short",
});
const numberFormat = new Intl.NumberFormat("en-IN");
const money = (value) => (value == null ? "—" : invoiceMoney(value));
const time = (value) =>
  value && Number.isFinite(new Date(value).getTime())
    ? dateFormat.format(new Date(value))
    : "—";
const loadSummary = async (signal) =>
  mapDashboardOverview(await getDashboardOverview(signal));
const loadActivity = async (signal, { kind, before }) => {
  const page = await getCustomerActivity(kind, before, signal);
  if (
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > 20 ||
    !page.items.every(
      (item) => typeof item.id === "string" && /^[1-9]\d{0,19}$/.test(item.id),
    ) ||
    (page.nextCursor !== null && page.nextCursor !== page.items.at(-1)?.id)
  )
    throw Error("Invalid activity response");
  return page;
};

function Metric({ icon: Icon, title, value, note, loading, wallet }) {
  return (
    <section
      className={`ptg-panel pt-fin-metric${wallet ? " ptg-wallet" : ""}`}
    >
      <div className="ptg-metric-label">
        <Icon aria-hidden="true" />
        <h2>{title}</h2>
      </div>
      {loading ? (
        <span
          className="pt-fin-skeleton pt-fin-value-placeholder"
          aria-hidden="true"
        />
      ) : (
        <strong className="pt-fin-value">{value}</strong>
      )}
      <p>{note}</p>
    </section>
  );
}
function ActivityChart({ trend, loading }) {
  const valid =
    Array.isArray(trend) &&
    trend.length === 7 &&
    trend.every((row) => Number.isFinite(row.amount) && row.amount >= 0);
  const max = valid ? Math.max(1, ...trend.map((row) => row.amount)) : 1;
  return (
    <section className="ptg-panel pt-fin-chart-panel">
      <div className="pt-fin-section-head">
        <div>
          <h2>Transaction activity</h2>
          <p>Verified Add Money and payout volume · last 7 days (IST)</p>
        </div>
      </div>
      {valid ? (
        <div
          className="pt-fin-chart"
          role="group"
          aria-label="Daily verified transaction volumes"
        >
          {trend.map((row, i) => (
            <div className="pt-fin-bar-col" key={i}>
              <span className="pt-fin-chart-amount">
                {money(row.amount.toFixed(2))}
              </span>
              <div className="pt-fin-bar-track">
                <div
                  className="pt-fin-bar"
                  style={{ height: `${(row.amount / max) * 100}%` }}
                />
              </div>
              <span>{row.label}</span>
            </div>
          ))}
        </div>
      ) : loading ? (
        <div
          className="pt-fin-chart-placeholder pt-fin-skeleton"
          aria-hidden="true"
        />
      ) : (
        <p className="pt-fin-empty">Verified activity is unavailable.</p>
      )}
    </section>
  );
}
function Status({ status }) {
  return (
    <span className="pt-fin-status" data-status={status}>
      {String(status ?? "Unknown")
        .replaceAll("_", " ")
        .toLowerCase()}
    </span>
  );
}
function Rows({ kind, page }) {
  const ledger = kind === "ledger";
  const columns = ledger
    ? ["Date & time", "Source", "Entry type", "Amount", "Balance after"]
    : [
        "Date & time",
        "Transaction",
        "Reference",
        "Amount",
        "Status",
        "Details",
      ];
  return (
    <div className="ptg-table-scroll pt-fin-table">
      <table>
        <thead>
          <tr>
            {columns.map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {page.items.length ? (
            page.items.map((row) =>
              ledger ? (
                <tr key={row.id}>
                  <td>{time(row.createdAt)}</td>
                  <td>{labels[row.source] ?? labels.other}</td>
                  <td>
                    <Status status={row.entryType} />
                  </td>
                  <td className="pt-fin-number">{money(row.amount)}</td>
                  <td className="pt-fin-number">{money(row.balanceAfter)}</td>
                </tr>
              ) : (
                <tr key={row.id}>
                  <td>{time(row.createdAt)}</td>
                  <td>
                    <strong>
                      {kind === "payin" ? gatewayName(row.gateway) : "Payout"}
                    </strong>
                    {kind === "payin" && (
                      <small>{invoiceSettlement(row)}</small>
                    )}
                  </td>
                  <td>
                    <span className="pt-fin-reference" title={row.requestId}>
                      {row.requestId}
                    </span>
                  </td>
                  <td className="pt-fin-number">{money(row.amount)}</td>
                  <td>
                    <Status
                      status={
                        kind === "payin" ? invoiceStatus(row) : row.status
                      }
                    />
                    {row.reconciliation_required && (
                      <small>Reconciliation required</small>
                    )}
                  </td>
                  <td>
                    <Link
                      className="pt-fin-detail"
                      to={
                        kind === "payin"
                          ? invoicePath(row.requestId)
                          : dmtInvoicePath(row.id)
                      }
                    >
                      {kind === "payin" &&
                      !row.checkoutIssued &&
                      row.status !== "SUCCESS"
                        ? "Check status"
                        : "View details"}{" "}
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </Link>
                  </td>
                </tr>
              ),
            )
          ) : (
            <tr>
              <td colSpan={columns.length} className="pt-fin-empty">
                <History size={22} aria-hidden="true" />
                <strong>
                  No{" "}
                  {ledger
                    ? "wallet entries"
                    : kind === "payin"
                      ? "Add Money transactions"
                      : "payout transactions"}{" "}
                  found
                </strong>
                <span>Recorded activity will appear here.</span>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
function HistoryPanel({ wallet, session }) {
  const [kind, setKind] = useState(wallet ? "ledger" : "payin");
  const [cursors, setCursors] = useState([undefined]);
  const before = cursors.at(-1);
  const params = useMemo(
    () => ({ kind, before, session }),
    [kind, before, session],
  );
  const result = useReadApi({
    key: ["wallet-activity", params],
    load: ({ signal }) => loadActivity(signal, params),
  });
  const page = result.data;
  const changeKind = (next) => {
    if (kind !== next) {
      setKind(next);
      setCursors([undefined]);
    }
  };
  return (
    <section className="ptg-panel pt-fin-history" aria-busy={result.loading}>
      <div className="pt-fin-section-head">
        <div>
          <h2>{wallet ? "Wallet activity" : "Transaction history"}</h2>
          <p>
            {wallet
              ? "Posted main-wallet ledger entries · newest first"
              : "Browse Add Money and payout records · newest first"}
          </p>
        </div>
        <button
          type="button"
          className="ptg-pill"
          onClick={result.refresh}
          disabled={result.loading}
        >
          <RefreshCw size={16} aria-hidden="true" />
          Refresh
        </button>
      </div>
      {!wallet && (
        <div className="pt-fin-tabs" role="group" aria-label="Transaction type">
          {[
            ["payin", "Add Money"],
            ["payout", "Payouts"],
          ].map(([value, label]) => (
            <button
              type="button"
              key={value}
              aria-pressed={kind === value}
              onClick={() => changeKind(value)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {result.failed && (
        <p className="pt-fin-note" role="status">
          {page
            ? result.failed
              ? "Refresh failed. Showing the last confirmed page."
              : "Refreshing the last confirmed page."
            : "Could not load activity. Use Refresh to retry."}
        </p>
      )}
      {page ? (
        <Rows kind={kind} page={page} />
      ) : result.loading ? (
        <div className="pt-fin-table-skeleton" role="status">
          <span className="ptg-sr">Loading activity</span>
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="pt-fin-skeleton" aria-hidden="true" />
          ))}
        </div>
      ) : null}
      <div className="pt-fin-pagination">
        <span>
          Page {cursors.length}
          {page ? ` · ${page.items.length} records` : ""}
        </span>
        <div>
          <button
            className="ptg-pill"
            type="button"
            disabled={cursors.length === 1 || result.loading}
            onClick={() => setCursors((old) => old.slice(0, -1))}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            Previous
          </button>
          <button
            className="ptg-pill"
            type="button"
            disabled={!page?.nextCursor || result.loading || result.failed}
            onClick={() => setCursors((old) => [...old, page.nextCursor])}
          >
            Next
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
function FinanceContent({ wallet, session }) {
  const summary = useReadApi({
    key: ["wallet-summary", session],
    load: ({ signal }) => loadSummary(signal),
  });
  const f = summary.data;
  return (
    <div className="pt-fin-page">
      <header className="pt-fin-page-head">
        <div>
          <h1>{wallet ? "Wallet" : "Transactions"}</h1>
          <p>
            {wallet
              ? "Manage your balances and review recorded wallet movements."
              : "Track your payments, transfers and financial activity."}
          </p>
        </div>
        <div className="pt-fin-actions">
          <button
            type="button"
            className="ptg-pill"
            onClick={summary.refresh}
            disabled={summary.loading}
          >
            <RefreshCw aria-hidden="true" /> Refresh summary
          </button>
          <Link className="ptg-pill" to={payout}>
            <ArrowUpRight aria-hidden="true" />
            Payout
          </Link>
          <Link className="ptg-pill pt-fin-primary" to={addMoney}>
            <ArrowDownLeft aria-hidden="true" />
            Add Money
          </Link>
        </div>
      </header>
      {summary.failed && (
        <div className="pt-fin-note" role="status">
          {f
            ? summary.failed
              ? "Summary refresh failed. Showing last confirmed figures."
              : "Refreshing last confirmed figures."
            : "Summary data unavailable."}{" "}
          <button type="button" className="ptg-pill" onClick={summary.refresh}>
            Retry summary
          </button>
        </div>
      )}
      <div
        className={`pt-fin-metrics${wallet ? " pt-fin-wallet-metrics" : ""}`}
      >
        {wallet ? (
          <>
            <Metric
              icon={Wallet}
              title="Main wallet"
              value={money(f?.balance)}
              note="Recorded main-wallet balance"
              loading={summary.loading}
              wallet
            />
            <Metric
              icon={Clock}
              title="Settlement wallet"
              value={money(f?.settlementBalance)}
              note="Verified T+1 funds awaiting release · not spendable"
              loading={summary.loading}
            />
            <Metric
              icon={Gift}
              title="Cashback credited"
              value={money(f?.savings)}
              note={`${f?.coinsCredited ?? "—"} Coins credited · lifetime`}
              loading={summary.loading}
            />
          </>
        ) : (
          <>
            <Metric
              icon={ArrowLeftRight}
              title="Total transactions"
              value={f ? numberFormat.format(f.transactionCount) : "—"}
              note="Add Money and payouts · all statuses"
              loading={summary.loading}
            />
            <Metric
              icon={IndianRupee}
              title="This month spent"
              value={money(f?.monthSpent)}
              note="Completed payouts and verification fees"
              loading={summary.loading}
            />
            <Metric
              icon={Gift}
              title="Total savings"
              value={money(f?.savings)}
              note={`${f?.coinsCredited ?? "—"} Coins credited · lifetime`}
              loading={summary.loading}
            />
          </>
        )}
      </div>
      {wallet ? (
        <div className="pt-fin-wallet-note">
          <Clock size={18} aria-hidden="true" />
          <p>
            Settlement funds become available only after verified release.
            Pending transfers and reservations can affect spendable funds.
          </p>
          <Link to={transactions} className="pt-fin-detail">
            Transaction history <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <ActivityChart trend={f?.trend} loading={summary.loading} />
      )}
      <HistoryPanel wallet={wallet} session={session} />
    </div>
  );
}
export default function CustomerFinancePage({ wallet = false }) {
  const kyc = useOutletContext();
  const { sessionTag } = useAuth();
  const approved = !kyc?.failed && kyc?.data?.view === "approved";
  if (kyc?.loading)
    return (
      <section className="ptg-panel" role="status">
        Verifying account access…
      </section>
    );
  if (!approved || !sessionTag || getSessionTag() !== sessionTag)
    return (
      <section className="ptg-panel pt-fin-history">
        <h1>{wallet ? "Wallet" : "Transactions"}</h1>
        <p>
          {kyc?.failed
            ? "Could not confirm verification status."
            : "An approved customer account is required to view financial activity."}
        </p>
        {kyc?.failed ? (
          <button type="button" className="ptg-pill" onClick={kyc.refresh}>
            Retry
          </button>
        ) : (
          <Link className="ptg-pill" to="/kyc">
            View KYC
          </Link>
        )}
      </section>
    );
  const session = `${sessionTag}:${getSessionRevision()}`;
  return (
    <FinanceContent
      key={`${session}:${wallet}`}
      wallet={wallet}
      session={session}
    />
  );
}
