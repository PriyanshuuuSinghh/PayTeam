import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { invoiceMoney } from "../pg5Invoice";
import { getTransactionHistory } from "./customerFinanceApi";
import { mapTransactionRow } from "./transactionHistory";

const firstPage = { offset: 0, previous: null };

export default function TransactionList({ payoutsOnly = false }) {
  const [page, setPage] = useState(firstPage);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState(null);
  const current = result?.page === page && result.revision === revision ? result : null;
  const offset = page.offset;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const { items, nextOffset } = await getTransactionHistory(offset, controller.signal, payoutsOnly);
        if (nextOffset !== null && (!Number.isSafeInteger(nextOffset) || nextOffset <= offset)) {
          throw new Error("Invalid transaction history offset");
        }
        const rows = items.map(mapTransactionRow);
        if (!controller.signal.aborted) setResult({ page, revision, rows, nextOffset });
      } catch {
        if (!controller.signal.aborted) setResult({ page, revision, error: true });
      }
    }
    void load();
    return () => controller.abort();
  }, [offset, page, payoutsOnly, revision]);

  function refresh() {
    setPage(firstPage);
    setRevision(value => value + 1);
  }

  return <section className="ptg-transactions-panel" aria-labelledby="customer-history-title" aria-busy={!current}>
    <header className="ptg-panel-head">
      <div><h2 id="customer-history-title" className="text-xl font-semibold">{payoutsOnly ? "Payout history" : "Transaction history"}</h2></div>
      <button className="ptg-pill" type="button" onClick={refresh}>Refresh transactions</button>
    </header>
    {!current && <p className="p-4" role="status">Loading transactions…</p>}
    {current?.error && <p className="p-4" role="alert">Transactions could not be loaded. Refresh to try again.</p>}
    {current?.rows?.length === 0 && <p className="p-4" role="status">No transactions yet.</p>}
    {current?.rows?.length > 0 && <div className="overflow-x-auto" role="region" aria-label="Transactions" tabIndex={0}>
      <table className="ptg-table w-full min-w-[560px] text-left text-sm">
        <thead><tr><th scope="col">Date</th><th scope="col">Service</th><th scope="col">Reference</th>
          <th scope="col">Amount</th><th scope="col">Status</th></tr></thead>
        <tbody>{current.rows.map(row => <tr key={row.id} className="border-t border-current/15">
          <td className="px-3 py-3">{row.date}</td><td className="px-3 py-3">{row.service}</td>
          <td className="break-all px-3 py-3"><Link to={row.invoiceUrl} className="underline">{row.description}</Link></td>
          <td className="whitespace-nowrap px-3 py-3">{invoiceMoney(row.amount)}</td>
          <td className="px-3 py-3"><span className="ptg-status" data-status={row.status}>{row.status}</span>
            {row.reconciliationRequired && <small className="block">Reconciliation required</small>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {(page.previous || current?.nextOffset != null) && <nav className="flex flex-wrap gap-2 p-4" aria-label="Transaction pages">
      {page.previous && <button className="ptg-pill" type="button" onClick={() => setPage(page.previous)}>Previous</button>}
      {current?.nextOffset != null && <button className="ptg-pill" type="button"
        onClick={() => setPage({ offset: current.nextOffset, previous: page })}>Next</button>}
    </nav>}
  </section>;
}
