import { Link } from "react-router-dom";
import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Wallet,
} from "lucide-react";
import {
  Button,
  Details,
  Dialog,
  Field,
  Notice,
  Page,
  ReadState,
} from "./OperationsUI";
import { useOperations } from "./hooks";
import { amount, date, filters, formatCount, label } from "./model";
import NewRefundDialog from "./NewRefundDialog";
import "./refunds.css";

const initialFilters = () => ({ ...filters() });

function RefundDetails({ row, close }) {
  return (
    <Dialog title="Refund details" close={close}>
      <Details
        items={[
          ["Refund reference", `#${row.id}`],
          ["Transaction reference", row.requestId],
          [
            "Customer",
            `${row.customerName || "Customer"} · #${row.customerId}`,
          ],
          ["Service", "DMT / Payout"],
          ["Original transfer amount", amount(row.transactionAmountPaise)],
          ["Refunded to MAIN wallet", amount(row.refundedPaise)],
          ["Original transaction status", label(row.transactionStatus)],
          ["Original transaction date (IST)", date(row.transactionAt)],
          ["Refund date (IST)", date(row.refundedAt)],
          ["Original debit ledger entry", `#${row.debitEntryId}`],
        ]}
      />
    </Dialog>
  );
}

export default function RefundsPage() {
  const [draft, setDraft] = useState(initialFilters);
  const [query, setQuery] = useState(initialFilters);
  const [selected, setSelected] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const result = useOperations("/refunds/history", query, true, true, revision);
  const data = result.failed || result.loading ? null : result.data;
  const edit = (key, value) => setDraft((old) => ({ ...old, [key]: value }));
  const page = (next) => setQuery((old) => ({ ...old, page: String(next) }));

  return (
    <Page
      title="Refunds"
      icon={RotateCcw}
      description="Initiate verified payout refunds and track credits returned to customer wallets."
      action={
        <div className="refunds-header-action">
          <Button
            primary
            onClick={() => {
              setNotice("");
              setCreating(true);
            }}
          >
            <Plus size={17} />
            New refund
          </Button>
        </div>
      }
    >
      <Notice>{notice}</Notice>
      <Link to="/admin/reports/bbps">BBPS refunds and payment status</Link>
      <div className="refunds-metrics">
        <article className="pt-metric">
          <span className="pt-metric-icon">
            <Receipt size={20} />
          </span>
          <div>
            <h2>Total refunds</h2>
            <strong>{formatCount(data?.total)}</strong>
          </div>
        </article>
        <article className="pt-metric success">
          <span className="pt-metric-icon">
            <Wallet size={20} />
          </span>
          <div>
            <h2>Total refunded amount</h2>
            <strong>{amount(data?.refundedPaise)}</strong>
          </div>
        </article>
      </div>
      <section className="pt-panel refunds-panel">
        <form
          className="ops-filters"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery({ ...draft, page: "1" });
          }}
        >
          <Field label="Search">
            <div className="ops-search">
              <Search size={16} />
              <input
                aria-label="Search refunds"
                placeholder="Transaction, refund or customer ID"
                value={draft.search}
                maxLength={64}
                onChange={(event) => edit("search", event.target.value)}
              />
            </div>
          </Field>
          <Field label="From (IST)">
            <input
              type="date"
              required
              value={draft.from}
              max={draft.to}
              onChange={(event) => edit("from", event.target.value)}
            />
          </Field>
          <Field label="To (IST)">
            <input
              type="date"
              required
              value={draft.to}
              min={draft.from}
              max={filters().to}
              onChange={(event) => edit("to", event.target.value)}
            />
          </Field>
          <div className="ops-filter-actions">
            <Button primary type="submit">
              Apply
            </Button>
            <Button
              onClick={() => {
                const initial = initialFilters();
                setDraft(initial);
                setQuery(initial);
              }}
            >
              Reset
            </Button>
            <Button
              title="Refresh refunds"
              aria-label="Refresh refunds"
              disabled={result.fetching}
              onClick={result.refresh}
            >
              <RefreshCw size={16} />
            </Button>
          </div>
        </form>
        <ReadState result={result}>
          {(payload) => (
            <>
              <div className="pt-table-surface">
                <div
                  className="pt-table-wrap"
                  role="region"
                  aria-label="Refund history"
                  tabIndex={0}
                >
                  <table className="pt-table refunds-table">
                    <thead>
                      <tr>
                        {[
                          "Refund date (IST)",
                          "Transaction ID",
                          "Customer",
                          "Service",
                          "Refund amount",
                          "Status",
                          "Action",
                        ].map((heading) => (
                          <th key={heading} scope="col">
                            {heading}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {payload.rows.map((row) => (
                        <tr key={row.id}>
                          <td>{date(row.refundedAt)}</td>
                          <td>
                            <strong>{row.requestId}</strong>
                            <small>Refund #{row.id}</small>
                          </td>
                          <td>
                            {row.customerName || "Customer"}
                            <small>#{row.customerId}</small>
                          </td>
                          <td>DMT / Payout</td>
                          <td className="refunds-amount">
                            {amount(row.refundedPaise)}
                          </td>
                          <td>
                            <span className="ops-badge" data-tone="success">
                              Refunded
                            </span>
                          </td>
                          <td>
                            <Button onClick={() => setSelected(row)}>
                              View
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!payload.rows.length && (
                    <div className="refunds-empty">
                      No refunds found for this period.
                    </div>
                  )}
                </div>
              </div>
              <div className="ops-pagination">
                <span>
                  {formatCount(payload.total)}{" "}
                  {payload.total === 1 ? "refund" : "refunds"}
                </span>
                <div>
                  <Button
                    aria-label="Previous page"
                    disabled={payload.page <= 1 || result.fetching}
                    onClick={() => page(payload.page - 1)}
                  >
                    <ArrowLeft size={16} />
                  </Button>
                  <span>
                    Page {payload.page} of{" "}
                    {Math.max(1, Math.ceil(payload.total / payload.pageSize))}
                  </span>
                  <Button
                    aria-label="Next page"
                    disabled={
                      payload.page * payload.pageSize >= payload.total ||
                      result.fetching
                    }
                    onClick={() => page(payload.page + 1)}
                  >
                    <ArrowRight size={16} />
                  </Button>
                </div>
              </div>
            </>
          )}
        </ReadState>
      </section>
      {creating && (
        <NewRefundDialog
          close={() => setCreating(false)}
          done={(row) => {
            setCreating(false);
            const recent = initialFilters();
            setDraft(recent);
            setQuery(recent);
            setRevision((value) => value + 1);
            setNotice(
              `Refund of ${amount(row.refundPaise)} credited to the customer’s MAIN wallet.`,
            );
          }}
        />
      )}
      {selected && (
        <RefundDetails row={selected} close={() => setSelected(null)} />
      )}
    </Page>
  );
}
