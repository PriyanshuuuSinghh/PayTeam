import { Link } from "react-router-dom";
import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ClipboardCheck,
  Clock,
  Flag,
  RefreshCw,
  Search,
} from "lucide-react";
import {
  Badge,
  Button,
  Details,
  Dialog,
  Field,
  Notice,
  Page,
  ReadState,
  Select,
  Tabs,
} from "./OperationsUI";
import { useMutation, useOperations } from "./hooks";
import { amount, date, formatCount, label } from "./model";
import { writeOperations } from "./operationsApi";
import "./reconciliation.css";

const services = [
  ["all", "All live services"],
  ["PG", "Add Money / PG"],
  ["DMT", "DMT / Payout"],
  ["BBPS", "BBPS"],
  ["DMT_TEST", "DMT development test"],
];
const serviceName = (value) =>
  services.find(([key]) => key === value)?.[1] || label(value);
const initial = {
  view: "queue",
  service: "all",
  state: "all",
  search: "",
  page: "1",
  pageSize: "25",
};
function statusCheckMessage(row) {
  switch (row.verificationResult) {
    case "VERIFIED_NOT_APPLIED":
      return "Provider status verified. PayTeam could not apply the result; the recorded platform status is shown above.";
    case "NOT_FOUND":
      return "The provider could not find this transaction. PayTeam status is unchanged by this check.";
    case "DEFERRED":
      return "Status verification is not due yet. Check again shortly.";
    case "NOT_CHECKED":
      return `Latest recorded PayTeam status: ${label(row.status)}`;
    default:
      return `Latest status: ${label(row.providerStatus || row.status)}${row.settlementStatus ? ` · ${label(row.settlementStatus)}` : ""}`;
  }
}
function TransactionDialog({ row, history, close, done }) {
  const mutation = useMutation();
  const [checked, setChecked] = useState(false);
  const canCheck = !history && row.statusCheckAvailable;
  return (
    <Dialog
      title={history ? "Resolution details" : "Transaction reconciliation"}
      close={close}
      busy={mutation.busy}
      drawer={false}
    >
      <div className="reconciliation-dialog-content">
        <Details
          items={[
            ["PayTeam transaction ID", row.requestId],
            [
              "Customer",
              `${row.customerName || "Customer"} · #${row.customerId}`,
            ],
            ["Service", serviceName(row.service)],
            ...(row.gateway ? [["Gateway", row.gateway]] : []),
            ["Transaction amount", amount(row.amountPaise)],
            ...(row.heldPaise != null
              ? [["Held in MAIN wallet", amount(row.heldPaise)]]
              : []),
            ["Platform status", label(row.status)],
            ...(row.providerStatus &&
            (row.providerStatus !== row.status ||
              row.verificationResult === "VERIFIED_NOT_APPLIED")
              ? [["Provider status", label(row.providerStatus)]]
              : []),
            ...(row.settlementStatus
              ? [["Settlement status", label(row.settlementStatus)]]
              : []),
            ["Provider reference", row.providerReference || "—"],
            [
              row.service === "BBPS" ? "Operator reference" : "UTR",
              row.utr || "—",
            ],
            [
              history ? "Recorded (IST)" : "Transaction date (IST)",
              date(row.createdAt),
            ],
            ...(history
              ? [
                  ["Verified evidence reference", row.evidenceReference],
                  ["Recorded by", `Admin #${row.adminId}`],
                ]
              : []),
          ]}
        />
        <Notice error>{mutation.error}</Notice>
        {checked && !mutation.error && (
          <Notice>{statusCheckMessage(row)}</Notice>
        )}
        <div className="ops-form-actions">
          <Button onClick={close} disabled={mutation.busy}>
            Close
          </Button>
          {canCheck && (
            <Button
              primary
              disabled={mutation.busy}
              onClick={() => {
                setChecked(false);
                void mutation.run(
                  () =>
                    writeOperations(
                      `/reconciliation/check-status/${row.service}/${encodeURIComponent(row.requestId)}`,
                      {},
                    ),
                  (outcome) => {
                    setChecked(true);
                    done(outcome);
                  },
                );
              }}
            >
              <RefreshCw size={16} />
              {mutation.busy ? "Checking…" : "Check Status"}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
export default function ReconciliationPage() {
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState(null);
  const result = useOperations(
    "/reconciliation/queue",
    query,
    true,
    true,
    revision,
  );
  const history = query.view === "history";
  const data = result.failed || result.loading ? null : result.data;
  const setView = (view) => {
    const next = { ...initial, view };
    setDraft(next);
    setQuery(next);
  };
  const edit = (key, value) => setDraft((old) => ({ ...old, [key]: value }));
  const metric = history
    ? [["Recorded resolutions", data?.summary.total, ClipboardCheck]]
    : [
        ["Total unresolved", data?.summary.total, ClipboardCheck],
        ["Flagged for reconciliation", data?.summary.flagged, Flag],
        ["Awaiting confirmation", data?.summary.awaiting, Clock],
      ];
  return (
    <Page
      title="Reconciliation"
      icon={ClipboardCheck}
      description="Track unresolved payments and check their latest status."
    >
      <Link to="/admin/reconciliation/payout">Funded payout reconciliation</Link>
      <Tabs
        items={[
          ["queue", "Unresolved transactions"],
          ["history", "Recorded DMT resolutions"],
        ]}
        value={query.view}
        onChange={setView}
      />
      <div className="reconciliation-metrics">
        {metric.map(([title, value, Icon]) => (
          <article key={title} className="pt-metric">
            <span className="pt-metric-icon">
              <Icon size={20} />
            </span>
            <div>
              <h2>{title}</h2>
              <strong>{formatCount(value)}</strong>
            </div>
          </article>
        ))}
      </div>
      <section className="pt-panel reconciliation-panel">
        <form
          className="ops-filters"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery({ ...draft, page: "1" });
          }}
        >
          <Field label="Search">
            <div className="ops-search">
              <Search size={16} />
              <input
                aria-label="Search transactions"
                placeholder={
                  history
                    ? "Transaction, customer or evidence reference"
                    : "Transaction, customer or provider reference"
                }
                maxLength={255}
                value={draft.search}
                onChange={(e) => edit("search", e.target.value)}
              />
            </div>
          </Field>
          {!history && (
            <>
              <Field label="Service">
                <Select
                  aria-label="Service"
                  options={services}
                  value={draft.service}
                  onChange={(e) => edit("service", e.target.value)}
                />
              </Field>
              <Field label="Review status">
                <Select
                  aria-label="Review status"
                  options={[
                    ["all", "All unresolved"],
                    ["flagged", "Flagged"],
                    ["awaiting", "Awaiting confirmation"],
                  ]}
                  value={draft.state}
                  onChange={(e) => edit("state", e.target.value)}
                />
              </Field>
            </>
          )}
          <div className="ops-filter-actions">
            <Button primary type="submit">
              Apply
            </Button>
            <Button onClick={() => setView(query.view)}>Reset</Button>
            <Button
              aria-label="Refresh reconciliation"
              title="Refresh reconciliation"
              disabled={result.fetching}
              onClick={result.refresh}
            >
              <RefreshCw size={16} />
            </Button>
          </div>
        </form>
        {query.service === "DMT_TEST" && (
          <Notice>
            Development test transactions are separate from live service totals.
          </Notice>
        )}
        <ReadState result={result}>
          {(payload) => (
            <>
              <div className="pt-table-surface">
                <div
                  className="pt-table-wrap"
                  role="region"
                  aria-label="Reconciliation records"
                  tabIndex={0}
                >
                  <table className="pt-table reconciliation-table">
                    <thead>
                      <tr>
                        {[
                          history ? "Recorded (IST)" : "Initiated (IST)",
                          "Transaction ID",
                          "Customer",
                          "Service",
                          "Amount",
                          "Transaction status",
                          history ? "Evidence" : "Review status",
                          "Action",
                        ].map((name) => (
                          <th key={name} scope="col">
                            {name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {payload.rows.map((row) => (
                        <tr key={row.id}>
                          <td>{date(row.createdAt)}</td>
                          <td>
                            <strong>{row.requestId}</strong>
                          </td>
                          <td>
                            {row.customerName || "Customer"}
                            <small>#{row.customerId}</small>
                          </td>
                          <td>
                            {serviceName(row.service)}
                            {row.gateway && <small>{row.gateway}</small>}
                          </td>
                          <td>{amount(row.amountPaise)}</td>
                          <td>
                            <Badge value={row.status} />
                          </td>
                          <td>
                            {history ? (
                              row.evidenceReference
                            ) : (
                              <span
                                className="ops-badge"
                                data-tone={row.flagged ? "warning" : "neutral"}
                              >
                                {row.flagged
                                  ? "Flagged"
                                  : "Awaiting confirmation"}
                              </span>
                            )}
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
                    <div className="reconciliation-empty">
                      {history
                        ? "No recorded DMT resolutions."
                        : "No unresolved transactions match these filters."}
                    </div>
                  )}
                </div>
              </div>
              <div className="ops-pagination">
                <span>
                  {formatCount(payload.total)}{" "}
                  {payload.total === 1 ? "record" : "records"}
                </span>
                <div>
                  <Button
                    aria-label="Previous page"
                    disabled={payload.page <= 1 || result.fetching}
                    onClick={() =>
                      setQuery((old) => ({
                        ...old,
                        page: String(payload.page - 1),
                      }))
                    }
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
                    onClick={() =>
                      setQuery((old) => ({
                        ...old,
                        page: String(payload.page + 1),
                      }))
                    }
                  >
                    <ArrowRight size={16} />
                  </Button>
                </div>
              </div>
            </>
          )}
        </ReadState>
      </section>
      {selected && (
        <TransactionDialog
          row={selected}
          history={history}
          close={() => setSelected(null)}
          done={(outcome) => {
            setSelected((old) => ({ ...old, ...outcome }));
            setQuery((old) => ({ ...old, page: "1" }));
            setRevision((n) => n + 1);
          }}
        />
      )}
    </Page>
  );
}
