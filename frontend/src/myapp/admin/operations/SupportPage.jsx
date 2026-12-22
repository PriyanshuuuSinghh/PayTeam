import { useState } from "react";
import { Link } from "react-router-dom";
import { MessageCircle, Plus } from "lucide-react";
import { date, label } from "./model";
import { writeOperations } from "./operationsApi";
import {
  Badge,
  Button,
  Details,
  Dialog,
  Field,
  History,
  List,
  Notice,
  Page,
  ReadState,
  Select,
} from "./OperationsUI";
import { useMutation, useOperations } from "./hooks";
const statuses = ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER", "RESOLVED"];
const categories = [
  "PAYMENT",
  "PAYOUT",
  "BBPS",
  "REFUND",
  "KYC",
  "WALLET",
  "ACCOUNT",
  "TECHNICAL",
  "OTHER",
];
function CustomerSupportContact() {
  const settings = useOperations("/support-settings", undefined, false);
  return (
    <ReadState result={settings}>
      {(data) => (
        <section className="pt-panel ops-section">
          <h2>Contact support</h2>
          <Details
            items={[
              ["Email", data.supportEmail || "Not configured"],
              ["Phone", data.supportPhone || "Not configured"],
              ["Support hours", data.supportHours || "Not configured"],
            ]}
          />
          {data.supportNotice && <Notice>{data.supportNotice}</Notice>}
        </section>
      )}
    </ReadState>
  );
}
function TicketCreate({ close, done }) {
  const mutation = useMutation(),
    [clientKey] = useState(() => crypto.randomUUID()),
    [category, setCategory] = useState("PAYMENT"),
    [subject, setSubject] = useState(""),
    [requestId, setRequest] = useState(""),
    [message, setMessage] = useState("");
  return (
    <Dialog title="New support ticket" close={close} busy={mutation.busy}>
      <form
        className="ops-form"
        onSubmit={(e) => {
          e.preventDefault();
          void mutation.run(
            () =>
              writeOperations(
                "/support",
                {
                  clientKey,
                  category,
                  subject,
                  requestId: requestId.trim() || null,
                  message,
                },
                { isAdmin: false },
              ),
            done,
          );
        }}
      >
        <Field label="Category">
          <Select
            options={categories}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            disabled={mutation.busy}
          />
        </Field>
        <Field label="Subject">
          <input
            value={subject}
            required
            maxLength={160}
            onChange={(e) => setSubject(e.target.value)}
            disabled={mutation.busy}
          />
        </Field>
        <Field label="Your transaction reference (optional)">
          <input
            value={requestId}
            maxLength={64}
            onChange={(e) => setRequest(e.target.value)}
            disabled={mutation.busy}
          />
        </Field>
        <Field label="Describe the issue">
          <textarea
            value={message}
            required
            maxLength={2000}
            rows={6}
            onChange={(e) => setMessage(e.target.value)}
            disabled={mutation.busy}
          />
        </Field>
        <Notice>
          Do not include passwords, OTPs, card numbers or Aadhaar details.
        </Notice>
        <Notice error>{mutation.error}</Notice>
        <div className="ops-form-actions">
          <Button onClick={close} disabled={mutation.busy}>
            Cancel
          </Button>
          <Button primary type="submit" disabled={mutation.busy}>
            {mutation.busy ? "Submitting…" : "Submit ticket"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
function TicketDetail({ entity, admin, close, changed }) {
  const detail = useOperations(`/support/${entity}`, undefined, admin);
  const mutation = useMutation();
  function done(record) {
    detail.replaceData(record);
    changed();
  }
  return (
    <Dialog title={`Ticket #${entity}`} close={close} busy={mutation.busy}>
      <ReadState result={detail}>
        {(record) => (
          <TicketConversation
            key={record.revision}
            record={record}
            admin={admin}
            mutation={mutation}
            done={done}
          />
        )}
      </ReadState>
    </Dialog>
  );
}
function TicketConversation({ record, admin, mutation, done }) {
  const [message, setMessage] = useState(""),
    [visibility, setVisibility] = useState("PUBLIC"),
    [clientKey] = useState(() => crypto.randomUUID()),
    [status, setStatus] = useState(record.status),
    [priority, setPriority] = useState(record.priority),
    [note, setNote] = useState("");
  const closed = record.status === "RESOLVED";
  return (
    <>
      <Details
        items={[
          ["Subject", record.subject],
          ["Customer", `#${record.customerId}`],
          ["Category", label(record.category)],
          ["Transaction", record.requestId],
          ["Priority", label(record.priority)],
          ["Status", <Badge key="status" value={record.status} />],
          ["Opened", date(record.createdAt)],
        ]}
      />
      {admin && (
        <Link className="ops-link" to={`/admin/users/${record.customerId}`}>
          View customer profile
        </Link>
      )}
      <section className="ops-section">
        <h3 className="ops-section-heading">Conversation</h3>
        <div
          className="ops-conversation"
          role="log"
          aria-label="Ticket conversation"
        >
          {record.messages.map((entry) => (
            <article
              className="ops-message"
              key={entry.id}
              data-private={entry.visibility === "INTERNAL"}
            >
              <strong>
                {entry.visibility === "INTERNAL"
                  ? "Internal admin note"
                  : entry.authorRole === "ADMIN"
                    ? "PayTeam support"
                    : "Customer"}
              </strong>
              <small>{date(entry.createdAt)}</small>
              <p>{entry.body}</p>
            </article>
          ))}
        </div>
      </section>
      {!closed && (
        <form
          className="ops-form"
          onSubmit={(e) => {
            e.preventDefault();
            void mutation.run(
              () =>
                writeOperations(
                  `/support/${record.id}/replies`,
                  { clientKey, revision: record.revision, message, visibility },
                  { isAdmin: admin },
                ),
              done,
            );
          }}
        >
          {admin && (
            <Field label="Reply type">
              <Select
                options={[
                  ["PUBLIC", "Customer reply"],
                  ["INTERNAL", "Internal note (admin only)"],
                ]}
                value={visibility}
                onChange={(e) => setVisibility(e.target.value)}
                disabled={mutation.busy}
              />
            </Field>
          )}
          <Field label="Message">
            <textarea
              value={message}
              required
              maxLength={2000}
              rows={4}
              onChange={(e) => setMessage(e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <div className="ops-form-actions">
            <Button
              primary
              type="submit"
              disabled={mutation.busy || !message.trim()}
            >
              {mutation.busy
                ? "Saving…"
                : visibility === "INTERNAL"
                  ? "Add note"
                  : "Send reply"}
            </Button>
          </div>
        </form>
      )}
      {admin && (
        <form
          className="ops-form"
          onSubmit={(e) => {
            e.preventDefault();
            void mutation.run(
              () =>
                writeOperations(
                  `/support/${record.id}`,
                  { revision: record.revision, status, priority, note },
                  { method: "patch" },
                ),
              done,
            );
          }}
        >
          <h3 className="ops-section-heading">Ticket management</h3>
          <div className="ops-form-grid">
            <Field label="Status">
              <Select
                options={statuses}
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                disabled={mutation.busy}
              />
            </Field>
            <Field label="Priority">
              <Select
                options={["NORMAL", "HIGH", "URGENT"]}
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                disabled={mutation.busy}
              />
            </Field>
          </div>
          <Field label="Change reason">
            <textarea
              value={note}
              required
              maxLength={500}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <div className="ops-form-actions">
            <Button
              type="submit"
              primary
              disabled={
                mutation.busy ||
                !note.trim() ||
                (record.status === status && record.priority === priority)
              }
            >
              Update ticket
            </Button>
          </div>
        </form>
      )}
      <Notice error>{mutation.error}</Notice>
      {admin && <History events={record.history} />}
    </>
  );
}
export function SupportPage({ admin = true }) {
  const [selected, setSelected] = useState(null),
    [creating, setCreating] = useState(false),
    [revision, setRevision] = useState(0);
  const changed = () => setRevision((v) => v + 1);
  return (
    <Page
      title={admin ? "Support & Complaints" : "Help & support"}
      icon={MessageCircle}
      description={
        admin
          ? "Track customer tickets, replies and resolution history."
          : "Open a ticket and follow your conversation with PayTeam."
      }
      action={
        !admin && (
          <Button primary onClick={() => setCreating(true)}>
            <Plus size={16} />
            New ticket
          </Button>
        )
      }
    >
      {!admin && <CustomerSupportContact />}
      <List
        path="/support"
        isAdmin={admin}
        statuses={statuses}
        revision={revision}
        searchLabel={
          admin ? "Ticket, customer or request ID" : "Ticket or request ID"
        }
        onRow={(row) => setSelected(row.id)}
        metrics={[
          { name: "Open", statuses: ["OPEN"] },
          {
            name: "In progress",
            statuses: ["IN_PROGRESS", "WAITING_CUSTOMER"],
          },
          { name: "Resolved", statuses: ["RESOLVED"] },
        ]}
        columns={[
          { name: "Ticket", render: (r) => `#${r.id}` },
          ...(admin
            ? [{ name: "Customer", render: (r) => `#${r.customerId}` }]
            : []),
          {
            name: "Subject",
            render: (r) => (
              <span className="ops-cell-wrap">
                <strong>{r.subject}</strong>
                <small>{label(r.category)}</small>
              </span>
            ),
          },
          { name: "Priority", render: (r) => <Badge value={r.priority} /> },
          { name: "Status", render: (r) => <Badge value={r.status} /> },
          { name: "Updated (IST)", render: (r) => date(r.updatedAt) },
        ]}
      />
      {creating && (
        <TicketCreate
          close={() => setCreating(false)}
          done={(ticket) => {
            setCreating(false);
            changed();
            setSelected(ticket.id);
          }}
        />
      )}
      {selected && (
        <TicketDetail
          entity={selected}
          admin={admin}
          close={() => setSelected(null)}
          changed={changed}
        />
      )}
    </Page>
  );
}
export function CustomerSupportPage() {
  return <SupportPage admin={false} />;
}
