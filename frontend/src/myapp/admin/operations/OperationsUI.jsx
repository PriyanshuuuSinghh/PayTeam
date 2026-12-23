import { useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ClipboardList,
  RefreshCw,
  Search,
} from "lucide-react";
import WorkspaceDialog from "../../../layout/workspace/WorkspaceDialog";
import { date, errorText, filters, formatCount, label } from "./model";
import { useOperations } from "./hooks";
import "../components/adminReports.css";
import "./operations.css";

export function Page({ title, icon: Icon, description, action, children }) {
  return (
    <div className="pt-reports pt-ops">
      <header className="ops-header">
        <div className="pt-title-group">
          <span className="pt-heading-icon">
            <Icon size={23} />
          </span>
          <div className="pt-report-title">
            <h1>{title}</h1>
            <p>{description}</p>
          </div>
        </div>
        {action}
      </header>
      {children}
    </div>
  );
}
export function Tabs({ items, value, onChange }) {
  return (
    <div className="ops-tabs" role="group" aria-label="View">
      {items.map(([key, name]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
export function Button({ children, primary = false, ...props }) {
  return (
    <button
      type="button"
      className={`pt-button ${primary ? "pt-primary" : ""}`}
      {...props}
    >
      {children}
    </button>
  );
}
export function Notice({ children, error = false }) {
  if (!children) return null;
  return (
    <div
      className={`ops-notice ${error ? "ops-error" : ""}`}
      role={error ? "alert" : "status"}
    >
      {error && <AlertCircle size={16} />}
      <span>{children}</span>
    </div>
  );
}
export function Badge({ value, caption }) {
  const tone = [
    "RESOLVED",
    "READ",
    "MATCHED",
    "RELEASED",
    "SUCCESS",
    "EXTERNAL_REFUND_RECORDED",
  ].includes(value)
    ? "success"
    : [
          "REJECTED",
          "FAILED",
          "URGENT",
          "ESCALATED",
          "MISMATCH_CONFIRMED",
        ].includes(value)
      ? "danger"
      : [
            "OPEN",
            "IN_REVIEW",
            "WAITING_CUSTOMER",
            "PENDING",
            "UNREVIEWED",
            "IMPORTANT",
            "UNREAD",
            "IN_PROGRESS",
          ].includes(value)
        ? "warning"
        : "neutral";
  return (
    <span className="ops-badge" data-tone={tone}>
      {caption ?? label(value)}
    </span>
  );
}
export function Field({ label: caption, children }) {
  return (
    <label className="ops-field">
      <span>{caption}</span>
      {children}
    </label>
  );
}
export function Select({ options, ...props }) {
  return (
    <select {...props}>
      {options.map((option) => {
        const [value, name] = Array.isArray(option)
          ? option
          : [option, label(option)];
        return (
          <option key={value} value={value}>
            {name}
          </option>
        );
      })}
    </select>
  );
}
export function Dialog({ title, close, busy, children, drawer = true }) {
  return (
    <WorkspaceDialog
      title={title}
      drawer={drawer}
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="pt-reports pt-ops ops-dialog-body">{children}</div>
    </WorkspaceDialog>
  );
}
export function History({ events = [] }) {
  return (
    <section className="ops-history">
      <h3>Activity history</h3>
      {!events.length ? (
        <p className="ops-muted">No recorded activity.</p>
      ) : (
        <ol>
          {events.map((event) => (
            <li key={event.id}>
              <div>
                <strong>{label(event.action)}</strong>
                <small>
                  {date(event.createdAt)} · Admin / user #{event.actorId}
                </small>
              </div>
              {event.note && <p>{event.note}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
export function Details({ items }) {
  return (
    <dl className="ops-details">
      {items.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
export function ReadState({ result, children }) {
  if (result.loading)
    return (
      <div className="ops-empty" role="status">
        Loading records…
      </div>
    );
  if (result.failed)
    return (
      <div className="ops-empty">
        <Notice error>{errorText(result.error)}</Notice>
        <Button onClick={result.refresh}>Try again</Button>
      </div>
    );
  return result.data ? children(result.data) : null;
}
export function List({
  path,
  isAdmin = true,
  statuses,
  columns,
  metrics,
  searchLabel = "Case, request or customer ID",
  onRow,
  revision = 0,
  empty = "No records match these filters.",
}) {
  const [draft, setDraft] = useState(filters),
    [query, setQuery] = useState(filters);
  const result = useOperations(path, query, isAdmin, true, revision);
  const data = result.failed ? null : result.data;
  const summary = data?.summary;
  const total = summary
    ? Object.values(summary).reduce((a, b) => a + b, 0)
    : null;
  const cards =
    metrics ??
    statuses
      .slice(0, 3)
      .map((status) => ({ name: label(status), statuses: [status] }));
  function change(key, value) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }
  function apply(event) {
    event.preventDefault();
    setQuery({ ...draft, page: "1" });
  }
  function page(next) {
    setQuery((old) => ({ ...old, page: String(next) }));
  }
  return (
    <>
      <div className="pt-metrics ops-metrics">
        {[
          { name: "Total records", value: total },
          ...cards.map((card) => ({
            name: card.name,
            value: summary
              ? card.statuses.reduce(
                  (sum, status) => sum + (summary[status] || 0),
                  0,
                )
              : null,
          })),
        ].map((metric, index) => (
          <article className="pt-metric" key={metric.name}>
            <span className="pt-metric-icon">
              <ClipboardList size={20} />
            </span>
            <div>
              <h2>{metric.name}</h2>
              <strong>{formatCount(metric.value)}</strong>
              <p>{index === 0 ? "Selected period" : "Matching records"}</p>
            </div>
          </article>
        ))}
      </div>
      <section className="pt-panel ops-list">
        <form className="ops-filters" onSubmit={apply}>
          <Field label="Search">
            <div className="ops-search">
              <Search size={16} />
              <input
                aria-label="Search records"
                value={draft.search}
                maxLength={64}
                onChange={(e) => change("search", e.target.value)}
                placeholder={searchLabel}
              />
            </div>
          </Field>
          <Field label="From (IST)">
            <input
              type="date"
              required
              value={draft.from}
              max={draft.to}
              onChange={(e) => change("from", e.target.value)}
            />
          </Field>
          <Field label="To (IST)">
            <input
              type="date"
              required
              value={draft.to}
              min={draft.from}
              max={filters().to}
              onChange={(e) => change("to", e.target.value)}
            />
          </Field>
          <Field label="Status">
            <Select
              options={[["all", "All"], ...statuses]}
              value={draft.status}
              onChange={(e) => change("status", e.target.value)}
            />
          </Field>
          <div className="ops-filter-actions">
            <Button primary type="submit">
              Apply
            </Button>
            <Button
              onClick={() => {
                const initial = filters();
                setDraft(initial);
                setQuery(initial);
              }}
            >
              Reset
            </Button>
            <Button
              title="Refresh records"
              aria-label="Refresh records"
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
                  aria-label="Records"
                  tabIndex={0}
                >
                  <table className="pt-table ops-table">
                    <thead>
                      <tr>
                        {columns.map((column) => (
                          <th key={column.name} scope="col">
                            {column.name}
                          </th>
                        ))}
                        {onRow && <th scope="col">Action</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {payload.rows.map((row) => (
                        <tr key={row.id}>
                          {columns.map((column) => (
                            <td key={column.name}>{column.render(row)}</td>
                          ))}
                          {onRow && (
                            <td>
                              <Button onClick={() => onRow(row)}>View</Button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!payload.rows.length && (
                    <div className="ops-empty">
                      <ClipboardList size={25} />
                      <strong>{empty}</strong>
                    </div>
                  )}
                </div>
              </div>
              <div className="ops-pagination">
                <span>{formatCount(payload.total)} matching records</span>
                <div>
                  <Field label="Page size">
                    <Select
                      options={["10", "25", "50"]}
                      value={query.pageSize}
                      onChange={(e) => {
                        setDraft((prev) => ({
                          ...prev,
                          pageSize: e.target.value,
                        }));
                        setQuery((prev) => ({
                          ...prev,
                          pageSize: e.target.value,
                          page: "1",
                        }));
                      }}
                    />
                  </Field>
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
    </>
  );
}
