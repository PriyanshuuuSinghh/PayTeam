import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../../api/axios";
import { useAuth } from "../auth/useAuth.js";
import { formatDmtPaise } from "../services/payout/utils/dmtFormatters";
import { mapTransactionRow } from "./transactionHistory";

const firstPage = { offset: 0, previous: null };

export default function TransactionHistoryPage() {
  const { sessionTag } = useAuth();
  return <History key={sessionTag} />;
}

function History() {
  const [page, setPage] = useState(firstPage);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState(null);
  const current =
    result?.page === page && result.revision === revision ? result : null;
  const offset = page.offset;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await api.get("/payments/transactions", {
          params: { offset },
          signal: controller.signal,
        });
        const { items, nextOffset } = response.data.data;
        const rows = items.map(mapTransactionRow);
        if (!controller.signal.aborted)
          setResult({ page, revision, rows, nextOffset });
      } catch {
        if (!controller.signal.aborted)
          setResult({ page, revision, error: true });
      }
    }
    void load();
    return () => controller.abort();
  }, [offset, page, revision]);

  function refresh() {
    setPage(firstPage);
    setRevision((value) => value + 1);
  }

  return (
    <section
      className="ptg-panel ptg-transactions-panel"
      aria-labelledby="customer-history-title"
      aria-busy={!current}
    >
      <header className="ptg-panel-head">
        <div>
          <h1 id="customer-history-title" className="text-xl font-semibold">
            Transaction history
          </h1>
        </div>
        <button className="ptg-pill" type="button" onClick={refresh}>
          Refresh transactions
        </button>
      </header>
      {!current && (
        <p className="p-4" role="status">
          Loading transactions…
        </p>
      )}
      {current?.error && (
        <p className="p-4" role="alert">
          Transactions could not be loaded. Refresh to try again.
        </p>
      )}
      {current?.rows?.length === 0 && (
        <p className="p-4" role="status">
          No transactions yet.
        </p>
      )}
      {current?.rows?.length > 0 && (
        <div
          className="overflow-x-auto"
          role="region"
          aria-label="Transactions"
          tabIndex={0}
        >
          <table className="ptg-table w-full min-w-[560px] text-left text-sm">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Service</th>
                <th scope="col">Reference</th>
                <th scope="col">Amount</th>
                <th scope="col">Status</th>
                <th scope="col">Invoice</th>
              </tr>
            </thead>
            <tbody>
              {current.rows.map((row) => (
                <tr key={row.id} className="border-t border-current/15">
                  <td className="px-3 py-3">{row.date}</td>
                  <td className="px-3 py-3">{row.service}</td>
                  <td className="break-all px-3 py-3">
                    {row.description}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3">
                    {formatDmtPaise(row.amount.replace(".", ""))}
                  </td>
                  <td className="px-3 py-3">
                    <span className="ptg-status" data-status={row.status}>
                      {row.status}
                    </span>
                  </td>
                  <td className="px-3 py-3"><Link to={row.invoiceUrl} className="underline">View invoice</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(page.previous || current?.nextOffset != null) && (
        <nav
          className="flex flex-wrap gap-2 p-4"
          aria-label="Transaction pages"
        >
          {page.previous && (
            <button
              className="ptg-pill"
              type="button"
              onClick={() => setPage(page.previous)}
            >
              Previous
            </button>
          )}
          {current?.nextOffset != null && (
            <button
              className="ptg-pill"
              type="button"
              onClick={() =>
                setPage({ offset: current.nextOffset, previous: page })
              }
            >
              Next
            </button>
          )}
        </nav>
      )}
    </section>
  );
}
