import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Ticket,
} from "lucide-react";
import { Badge, Button, Field, ReadState, Select } from "./OperationsUI";
import { useOperations } from "./hooks";
import { date, filters, formatCount } from "./model";
import {
  selectSupportTab,
  supportTab,
  supportTabs,
  supportTabCount,
  supportFilterCount,
  supportCategories,
  supportFilters,
  supportLabel,
  supportOptions,
  supportPriorities,
} from "./supportModel";

const allOptions = (values) => [["all", "All"], ...supportOptions(values)];

function TicketRow({ row, onRow }) {
  return (
    <li className="support-ticket-row">
      <div className="support-ticket-main">
        <span className="support-ticket-meta">
          <strong>#{row.id}</strong>
          <span>{supportLabel(row.category)}</span>
        </span>
        <h3>{row.subject}</h3>
        <span className="support-ticket-customer">
          {row.customerName || "Customer"} · #{row.customerId}
        </span>
      </div>
      <div className="support-ticket-badges">
        <span className="support-priority" data-priority={row.priority}>
          <Badge value={row.priority} caption={supportLabel(row.priority)} />
        </span>
        <span className="support-status" data-status={row.status}>
          <Badge value={row.status} caption={supportLabel(row.status)} />
        </span>
      </div>
      <time className="support-ticket-time" dateTime={row.updatedAt}>
        {date(row.updatedAt)}
      </time>
      <Button onClick={() => onRow(row)} aria-label={`View ticket #${row.id}`}>
        View ticket <ChevronRight size={15} aria-hidden="true" />
      </Button>
    </li>
  );
}

export function SupportQueue({ revision, onRow }) {
  const [draft, setDraft] = useState(supportFilters);
  const [query, setQuery] = useState(supportFilters);
  const [expanded, setExpanded] = useState(false);
  const result = useOperations("/support", query, true, true, revision);
  const data = result.failed ? null : result.data;
  const activeTab = supportTab(query);
  const filterCount = supportFilterCount(query);
  useEffect(() => {
    if (!data || result.fetching) return;
    const page = String(Math.max(1, Math.ceil(data.total / data.pageSize)));
    if (Number(query.page) > Number(page)) {
      // A mutation can remove the last item from the current filtered page.
      // oxlint-disable-next-line react/set-state-in-effect
      setQuery((old) => ({ ...old, page }));
    }
  }, [data, result.fetching, query.page]);

  function change(key, value) {
    setDraft((old) => ({ ...old, [key]: value }));
  }
  function apply(next) {
    setDraft(next);
    setQuery(next);
  }
  function page(next) {
    setQuery((old) => ({ ...old, page: String(next) }));
  }
  function toggleFilters() {
    if (expanded) setDraft((old) => ({ ...query, search: old.search }));
    setExpanded(!expanded);
  }
  function applySearch(event) {
    event.preventDefault();
    const next = { ...query, search: draft.search.trim(), page: "1" };
    setQuery(next);
    setDraft((old) => ({ ...old, search: next.search }));
  }
  function applyFilters(event) {
    event.preventDefault();
    apply({
      ...query,
      from: draft.from,
      to: draft.to,
      category: draft.category,
      priority: draft.priority,
      page: "1",
    });
    setExpanded(false);
  }
  return (
    <section
      className="pt-panel support-queue"
      aria-label="Support ticket inbox"
    >
      <div
        className="support-inbox-tabs"
        role="group"
        aria-label="Ticket status"
      >
        {supportTabs.map(([key, title]) => (
          <button
            key={key}
            type="button"
            aria-pressed={activeTab === key}
            onClick={() => apply(selectSupportTab(query, key))}
          >
            <span>{title}</span>
            <span className="support-tab-count">
              {formatCount(supportTabCount(data, key))}
            </span>
          </button>
        ))}
      </div>
      <div className="support-toolbar">
        <form className="support-search-form" onSubmit={applySearch}>
          <div className="ops-search">
            <Search size={17} aria-hidden="true" />
            <input
              aria-label="Search tickets"
              maxLength={64}
              value={draft.search}
              onChange={(e) => change("search", e.target.value)}
              placeholder="Ticket, customer or transaction"
            />
          </div>
          <Button type="submit">Search</Button>
        </form>
        <div className="support-toolbar-actions">
          <Button
            aria-expanded={expanded}
            aria-controls="support-advanced-filters"
            onClick={toggleFilters}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            Filters{filterCount > 0 ? ` (${filterCount})` : ""}
          </Button>
          <Button
            aria-label="Refresh tickets"
            title="Refresh tickets"
            disabled={result.fetching}
            onClick={result.refresh}
          >
            <RefreshCw size={16} />
          </Button>
        </div>
      </div>
      {expanded && (
        <form
          id="support-advanced-filters"
          className="support-advanced-filters"
          onSubmit={applyFilters}
        >
          <Field label="From (IST)">
            <input
              type="date"
              value={draft.from}
              disabled={activeTab === "today"}
              required={!!draft.to}
              max={draft.to || filters().to}
              onChange={(e) => change("from", e.target.value)}
            />
          </Field>
          <Field label="To (IST)">
            <input
              type="date"
              value={draft.to}
              disabled={activeTab === "today"}
              required={!!draft.from}
              min={draft.from || undefined}
              max={filters().to}
              onChange={(e) => change("to", e.target.value)}
            />
          </Field>
          <Field label="Category">
            <Select
              options={allOptions(supportCategories)}
              value={draft.category}
              onChange={(e) => change("category", e.target.value)}
            />
          </Field>
          <Field label="Priority">
            <Select
              options={allOptions(supportPriorities)}
              value={draft.priority}
              onChange={(e) => change("priority", e.target.value)}
            />
          </Field>
          <div className="ops-filter-actions">
            <Button primary type="submit">
              Apply
            </Button>
            <Button
              onClick={() => {
                apply({
                  ...query,
                  from: "",
                  to: "",
                  category: "all",
                  priority: "all",
                  page: "1",
                });
                setExpanded(false);
              }}
            >
              Clear filters
            </Button>
          </div>
          {activeTab === "today" && (
            <p className="ops-muted support-filter-hint">
              Resolved today uses the current IST day. Select Resolved to filter
              by ticket creation date.
            </p>
          )}
        </form>
      )}
      <ReadState result={result}>
        {(payload) => (
          <>
            <div className="support-inbox-heading">
              <span aria-live="polite">
                {formatCount(payload.total)} matching tickets
              </span>
              <span>Last updated first</span>
            </div>
            {payload.rows.length ? (
              <ul className="support-ticket-list" aria-label="Support tickets">
                {payload.rows.map((row) => (
                  <TicketRow key={row.id} row={row} onRow={onRow} />
                ))}
              </ul>
            ) : (
              <div className="ops-empty support-inbox-empty">
                <Ticket size={28} />
                <strong>
                  {query.status === "all" && !query.search && !filterCount
                    ? "No support tickets yet."
                    : "No tickets match these filters."}
                </strong>
                {(query.status !== "all" ||
                  query.search ||
                  filterCount > 0) && (
                  <Button onClick={() => apply(supportFilters())}>
                    Clear all filters
                  </Button>
                )}
              </div>
            )}
            <div className="ops-pagination">
              <Field label="Page size">
                <Select
                  options={["10", "25", "50"]}
                  value={query.pageSize}
                  onChange={(event) => {
                    const pageSize = event.target.value;
                    setDraft((old) => ({ ...old, pageSize }));
                    setQuery((old) => ({ ...old, pageSize, page: "1" }));
                  }}
                />
              </Field>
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
  );
}
