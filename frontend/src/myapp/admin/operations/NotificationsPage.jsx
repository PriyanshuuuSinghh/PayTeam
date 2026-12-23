import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  MailPlus,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { date, formatCount } from "./model";
import { NotificationCard, SeverityBadge } from "./NotificationCard";
import { writeOperations } from "./operationsApi";
import {
  audienceLabel,
  notificationPayload,
  notificationSeverities,
} from "./notificationModel";
import {
  Button,
  Details,
  Dialog,
  Field,
  Notice,
  Page,
  ReadState,
  Select,
} from "./OperationsUI";
import { useMutation, useOperations } from "./hooks";
import "./notifications.css";

function NotificationComposer({ close, done }) {
  const mutation = useMutation();
  const [clientKey] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [audience, setAudience] = useState("CUSTOMER");
  const [severity, setSeverity] = useState("INFO");
  const [customer, setCustomer] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const payload = notificationPayload({
    clientKey,
    title,
    message,
    audience,
    customer,
    severity,
  });

  function change(setValue, value) {
    setValue(value);
    setConfirmed(false);
  }

  function submit(event) {
    event.preventDefault();
    if (!confirmed || !payload) return;
    void mutation.run(() => writeOperations("/notifications", payload), done);
  }

  return (
    <Dialog
      title="New notification"
      close={close}
      busy={mutation.busy}
      drawer={false}
    >
      <div className="notification-dialog-content">
        <form className="ops-form" onSubmit={submit}>
          <Field label="Title">
            <input
              required
              maxLength={120}
              value={title}
              onChange={(e) => change(setTitle, e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <Field label="Message">
            <textarea
              required
              rows={5}
              maxLength={1000}
              value={message}
              onChange={(e) => change(setMessage, e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <Field label="Severity">
            <Select
              options={notificationSeverities}
              value={severity}
              onChange={(e) => change(setSeverity, e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <Field label="Send to">
            <Select
              options={[
                ["CUSTOMER", "Specific customer"],
                ["ALL_ACTIVE", "All active customers"],
              ]}
              value={audience}
              onChange={(e) => change(setAudience, e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          {audience === "CUSTOMER" && (
            <Field label="Customer ID">
              <input
                required
                inputMode="numeric"
                pattern="[1-9][0-9]{0,19}"
                maxLength={20}
                value={customer}
                onChange={(e) => change(setCustomer, e.target.value)}
                disabled={mutation.busy}
              />
            </Field>
          )}
          <label className="ops-check">
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={mutation.busy}
            />
            I confirm the message and recipient(s). Sent notifications appear in
            the PayTeam inbox and cannot be edited.
          </label>
          <Notice error>{mutation.error}</Notice>
          <div className="ops-form-actions">
            <Button onClick={close} disabled={mutation.busy}>
              Cancel
            </Button>
            <Button
              primary
              type="submit"
              disabled={mutation.busy || !confirmed || !payload}
            >
              {mutation.busy ? "Sending…" : "Send notification"}
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}

const initialHistoryQuery = {
  search: "",
  status: "all",
  audience: "all",
  page: "1",
  pageSize: "25",
};

function NotificationHistory({ onView }) {
  const [search, setSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [query, setQuery] = useState(initialHistoryQuery);
  const result = useOperations("/notifications", query);

  // Search the entire server-side history, not just the currently loaded page.
  // Debounce typing; useOperations cancels superseded reads.
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery((old) =>
        old.search === search.trim()
          ? old
          : { ...old, search: search.trim(), page: "1" },
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  function filter(changes) {
    setQuery((old) => ({
      ...old,
      ...changes,
      search: search.trim(),
      page: "1",
    }));
  }

  function page(next) {
    setQuery((old) => ({ ...old, page: String(next) }));
  }

  const filtered =
    query.search || query.status !== "all" || query.audience !== "all";
  const waiting = search.trim() !== query.search;

  return (
    <section className="notification-history" aria-label="Notification history">
      <div
        className="ops-tabs notification-tabs"
        role="group"
        aria-label="Notification severity"
      >
        {[["all", "All"], ...notificationSeverities].map(([value, caption]) => (
          <button
            key={value}
            type="button"
            aria-pressed={query.status === value}
            onClick={() => filter({ status: value })}
          >
            {caption}
          </button>
        ))}
      </div>
      <div className="notification-toolbar">
        <form
          className="notification-search"
          onSubmit={(event) => {
            event.preventDefault();
            filter({});
          }}
        >
          <div className="ops-search">
            <Search size={16} aria-hidden="true" />
            <input
              aria-label="Search notifications"
              maxLength={64}
              value={search}
              placeholder="Search notifications"
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        </form>
        <Button
          aria-expanded={filtersOpen}
          aria-controls="notification-audience-filters"
          onClick={() => setFiltersOpen((old) => !old)}
        >
          <SlidersHorizontal size={16} aria-hidden="true" /> Filters
          {query.audience !== "all" && (
            <span
              className="notification-filter-dot"
              aria-label="Audience filter active"
            />
          )}
        </Button>
      </div>
      <div
        id="notification-audience-filters"
        className="pt-panel notification-audience-filters"
        hidden={!filtersOpen}
      >
        <Field label="Sent to">
          <Select
            options={[
              ["all", "All audiences"],
              ["ALL_ACTIVE", "All active customers"],
              ["CUSTOMER", "Specific customers"],
            ]}
            value={query.audience}
            onChange={(event) => filter({ audience: event.target.value })}
          />
        </Field>
        <Button
          onClick={() => {
            setSearch("");
            setQuery(initialHistoryQuery);
          }}
        >
          Reset
        </Button>
        <Button disabled={result.fetching || waiting} onClick={result.refresh}>
          <RefreshCw size={16} aria-hidden="true" /> Refresh
        </Button>
      </div>
      {waiting ? (
        <div className="ops-empty" role="status">
          Searching notifications…
        </div>
      ) : (
        <ReadState result={result}>
          {(payload) => (
            <>
              <div className="notification-card-list">
                {payload.rows.map((row) => (
                  <NotificationCard key={row.id} row={row} onView={onView} />
                ))}
                {!payload.rows.length && (
                  <div className="pt-panel ops-empty">
                    <Bell size={25} />
                    <strong>
                      {filtered
                        ? "No notifications match your filters."
                        : "No notifications sent yet."}
                    </strong>
                  </div>
                )}
              </div>
              <div className="ops-pagination">
                <span aria-live="polite">
                  {formatCount(payload.total)}{" "}
                  {payload.total === 1 ? "notification" : "notifications"}
                </span>
                {payload.total > payload.pageSize && (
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
                )}
              </div>
            </>
          )}
        </ReadState>
      )}
    </section>
  );
}

export function NotificationsPage() {
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState(null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState("");

  return (
    <Page
      title="Notifications"
      icon={Bell}
      description="Send messages to customers and view notification history."
      action={
        <div className="notification-header-action">
          <Button primary onClick={() => setCreating(true)}>
            <MailPlus size={16} /> New notification
          </Button>
        </div>
      }
    >
      <Notice>{notice}</Notice>
      <NotificationHistory key={revision} onView={setSelected} />
      {creating && (
        <NotificationComposer
          close={() => setCreating(false)}
          done={(record) => {
            setCreating(false);
            setRevision((value) => value + 1);
            setNotice(
              `Notification sent to ${formatCount(record.recipients)} ${Number(record.recipients) === 1 ? "customer" : "customers"}.`,
            );
          }}
        />
      )}
      {selected && (
        <Dialog
          title={selected.title}
          close={() => setSelected(null)}
          drawer={false}
        >
          <div className="notification-dialog-content">
            <Details
              items={[
                ["Notification", `#${selected.id}`],
                ["Sent to", audienceLabel(selected)],
                [
                  "Read",
                  `${formatCount(selected.readCount)}/${formatCount(selected.recipients)}`,
                ],
                ["Sent (IST)", date(selected.createdAt)],
                [
                  "Severity",
                  <SeverityBadge key="severity" value={selected.severity} />,
                ],
              ]}
            />
            <div className="ops-message">
              <p>{selected.body}</p>
            </div>
          </div>
        </Dialog>
      )}
    </Page>
  );
}
