import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CheckCircle2, Clock, MessageCircle, Plus } from "lucide-react";
import { amount, date, label } from "./model";
import { readOperations, writeOperations } from "./operationsApi";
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
import { SupportQueue } from "./SupportQueue";
import {
  supportStatuses as statuses,
  supportCategories as categories,
  supportOptions,
  supportLabel,
  customerConversationState,
} from "./supportModel";
import "./support.css";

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
export function TicketCreate({ admin, close, done, accountUpdate = false }) {
  const updatingAccount = !admin && accountUpdate;
  const mutation = useMutation(),
    lookup = useMutation(),
    [customerId, setCustomerId] = useState(""),
    [customer, setCustomer] = useState(null),
    [clientKey] = useState(() => crypto.randomUUID()),
    [category, setCategory] = useState(updatingAccount ? "ACCOUNT" : "PAYMENT"),
    [subject, setSubject] = useState(updatingAccount ? "Update account details" : ""),
    [requestId, setRequest] = useState(""),
    [message, setMessage] = useState("");
  const busy = mutation.busy || lookup.busy;
  const showReference = !updatingAccount || category !== "ACCOUNT";
  return (
    <Dialog title="New support ticket" close={close} busy={busy} drawer={false}>
      <div
        className={`support-dialog-content${admin ? "" : " support-customer-create"}`}
      >
        {admin && (
          <form
            className="ops-form support-customer-lookup"
            onSubmit={(e) => {
              e.preventDefault();
              setCustomer(null);
              void lookup.run(
                () =>
                  readOperations("/support/customer", {
                    customerId: customerId.trim(),
                  }),
                setCustomer,
              );
            }}
          >
            <div className="support-lookup-row">
              <Field label="Customer ID">
                <input
                  value={customerId}
                  required
                  inputMode="numeric"
                  pattern="[1-9][0-9]*"
                  maxLength={20}
                  disabled={busy}
                  onChange={(e) => {
                    setCustomerId(e.target.value);
                    setCustomer(null);
                    lookup.clear();
                  }}
                />
              </Field>
              <Button type="submit" disabled={busy}>
                {lookup.busy ? "Finding…" : "Find customer"}
              </Button>
            </div>
            <Notice error>{lookup.error}</Notice>
            {customer && (
              <Details
                items={[
                  ["Customer", customer.name],
                  ["Customer ID", `#${customer.id}`],
                ]}
              />
            )}
          </form>
        )}
        <form
          className="ops-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (admin && !customer) return;
            void mutation.run(
              () =>
                writeOperations(
                  "/support",
                  {
                    clientKey,
                    ...(admin ? { customerId: customer.id } : {}),
                    category,
                    subject,
                    requestId: showReference ? requestId.trim() || null : null,
                    message,
                  },
                  { isAdmin: admin },
                ),
              done,
            );
          }}
        >
          {updatingAccount && <p className="ops-muted">Request an update to your PayTeam account.</p>}
          <Field label="Category">
            <Select
              options={admin ? supportOptions(categories) : categories}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              disabled={busy}
            />
          </Field>
          <Field label="Subject">
            <input
              value={subject}
              required
              maxLength={160}
              onChange={(e) => setSubject(e.target.value)}
              disabled={busy}
            />
          </Field>
          {showReference && (
            <Field
              label={
                admin
                  ? "Transaction reference (optional)"
                  : "Your transaction reference (optional)"
              }
            >
              <input
                value={requestId}
                maxLength={64}
                onChange={(e) => setRequest(e.target.value)}
                disabled={busy}
              />
            </Field>
          )}
          <Field
            label={
              admin
                ? "Issue reported by customer (visible to customer)"
                : "Message"
            }
          >
            <textarea
              value={message}
              required
              maxLength={2000}
              rows={6}
              placeholder={admin ? undefined : updatingAccount ? "Describe which account details you want to update…" : "Describe the issue…"}
              onChange={(e) => setMessage(e.target.value)}
              disabled={busy}
            />
          </Field>
          <Notice>
            Do not include passwords, OTPs, card numbers or Aadhaar details.
          </Notice>
          <Notice error>{mutation.error}</Notice>
          <div className="ops-form-actions">
            <Button onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button
              primary
              type="submit"
              disabled={busy || (admin && !customer)}
            >
              {mutation.busy
                ? admin
                  ? "Submitting…"
                  : "Sending…"
                : admin
                  ? "Submit ticket"
                  : "Send message"}
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
function TicketDetail({ entity, admin, close, changed, justCreated }) {
  const detail = useOperations(`/support/${entity}`, undefined, admin);
  const mutation = useMutation();
  const [showConfirmation, setShowConfirmation] = useState(justCreated);
  function done(record) {
    detail.replaceData(record);
    setShowConfirmation(false);
    changed();
  }
  return (
    <Dialog
      title={`Ticket #${entity}`}
      close={close}
      busy={mutation.busy}
      drawer={false}
    >
      <div
        className={`support-dialog-content${admin ? " support-admin-detail" : " support-customer-detail"}`}
      >
        <ReadState result={detail}>
          {(record) => (
            <TicketConversation
              key={record.revision}
              record={record}
              admin={admin}
              mutation={mutation}
              done={done}
              close={close}
              showConfirmation={!admin && showConfirmation}
            />
          )}
        </ReadState>
      </div>
    </Dialog>
  );
}
export function TicketConversation({
  record,
  admin,
  mutation,
  done,
  close,
  showConfirmation = false,
}) {
  const [message, setMessage] = useState(""),
    [visibility, setVisibility] = useState("PUBLIC"),
    [clientKey] = useState(() => crypto.randomUUID()),
    [status, setStatus] = useState(record.status),
    [priority, setPriority] = useState(record.priority),
    [note, setNote] = useState(""),
    [addingDetails, setAddingDetails] = useState(false);
  const messageInput = useRef(null);
  const addDetailsButton = useRef(null);
  const restoreDetailsFocus = useRef(false);
  const closed = record.status === "RESOLVED";
  const customerState = admin
    ? null
    : customerConversationState(record, addingDetails);
  const waiting = customerState === "waiting" || customerState === "details";
  const showComposer =
    !closed &&
    (admin || customerState === "reply" || customerState === "details");

  useEffect(() => {
    if (addingDetails) messageInput.current?.focus();
    else if (restoreDetailsFocus.current) {
      restoreDetailsFocus.current = false;
      addDetailsButton.current?.focus();
    }
  }, [addingDetails]);

  function cancelDetails() {
    setMessage("");
    mutation.clear();
    restoreDetailsFocus.current = true;
    setAddingDetails(false);
  }
  const details = (
    <>
      <Details
        items={[
          ["Subject", record.subject],
          [
            "Customer",
            admin && record.customerName
              ? `${record.customerName} · #${record.customerId}`
              : `#${record.customerId}`,
          ],
          [
            "Category",
            admin ? supportLabel(record.category) : label(record.category),
          ],
          ["Transaction", record.requestId],
          [
            "Priority",
            admin ? (
              <span
                key="priority"
                className="support-priority"
                data-priority={record.priority}
              >
                <Badge value={record.priority} />
              </span>
            ) : (
              label(record.priority)
            ),
          ],
          [
            "Status",
            admin ? (
              <span
                key="status"
                className="support-status"
                data-status={record.status}
              >
                <Badge
                  value={record.status}
                  caption={supportLabel(record.status)}
                />
              </span>
            ) : (
              <Badge key="status" value={record.status} />
            ),
          ],
          ["Opened", date(record.createdAt)],
        ]}
      />
      {admin && (
        <Link className="ops-link" to={`/admin/users/${record.customerId}`}>
          View customer profile
        </Link>
      )}
      {admin && record.requestId && (
        <section className="ops-section">
          <h3 className="ops-section-heading">Linked transaction</h3>
          {record.transaction ? (
            <Details
              items={[
                ["Service", supportLabel(record.transaction.service)],
                ["Gateway", record.transaction.gateway],
                ["Amount", amount(record.transaction.amountPaise)],
                [
                  "Status",
                  <Badge
                    key="transaction-status"
                    value={record.transaction.status}
                  />,
                ],
                ["Provider reference", record.transaction.providerReference],
              ]}
            />
          ) : (
            <p className="ops-muted">No unique matching transaction found.</p>
          )}
        </section>
      )}
    </>
  );
  const conversation = (
    <>
      <section className="ops-section">
        <h3 className="ops-section-heading">Conversation</h3>
        <div
          className="ops-conversation"
          role="log"
          aria-label="Ticket conversation"
        >
          {record.messages
            .filter((entry) => admin || entry.visibility === "PUBLIC")
            .map((entry) => (
              <article
                className="ops-message"
                key={entry.id}
                data-private={entry.visibility === "INTERNAL"}
                data-author={admin ? undefined : entry.authorRole}
              >
                <strong>
                  {entry.visibility === "INTERNAL"
                    ? "Internal admin note"
                    : entry.authorRole === "ADMIN"
                      ? "PayTeam support"
                      : admin
                        ? "Customer"
                        : "You"}
                </strong>
                <small>{date(entry.createdAt)}</small>
                <p>{entry.body}</p>
              </article>
            ))}
        </div>
      </section>
      {waiting && (
        <div className="support-awaiting" role="status">
          <Clock size={16} aria-hidden="true" />
          Awaiting response from PayTeam support
        </div>
      )}
      {customerState === "waiting" && (
        <div className="ops-form-actions support-customer-actions">
          <Button
            ref={addDetailsButton}
            onClick={() => setAddingDetails(true)}
            disabled={mutation.busy}
          >
            Add more details
          </Button>
          <Button onClick={close} disabled={mutation.busy}>
            Close
          </Button>
        </div>
      )}
      {showComposer && (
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
                  ["PUBLIC", "Public reply (visible to customer)"],
                  ["INTERNAL", "Internal note (admin only)"],
                ]}
                value={visibility}
                onChange={(e) => setVisibility(e.target.value)}
                disabled={mutation.busy}
              />
            </Field>
          )}
          <Field
            label={
              admin ? "Message" : waiting ? "Additional details" : "Your reply"
            }
          >
            <textarea
              ref={messageInput}
              placeholder={
                admin
                  ? undefined
                  : waiting
                    ? "Add more details…"
                    : "Write your reply…"
              }
              value={message}
              required
              maxLength={2000}
              rows={4}
              onChange={(e) => setMessage(e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <div
            className={`ops-form-actions${admin ? "" : " support-customer-actions"}`}
          >
            {waiting && (
              <Button onClick={cancelDetails} disabled={mutation.busy}>
                Cancel
              </Button>
            )}
            <Button
              primary
              type="submit"
              disabled={mutation.busy || !message.trim()}
            >
              {mutation.busy
                ? admin
                  ? "Saving…"
                  : "Sending…"
                : visibility === "INTERNAL"
                  ? "Add note"
                  : waiting
                    ? "Send message"
                    : "Send reply"}
            </Button>
          </div>
        </form>
      )}
    </>
  );
  const management = admin && (
    <>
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
              options={supportOptions(statuses)}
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
            rows={2}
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
            {closed && status !== "RESOLVED"
              ? "Reopen ticket"
              : !closed && status === "RESOLVED"
                ? "Resolve ticket"
                : "Update ticket"}
          </Button>
        </div>
      </form>
    </>
  );
  return admin ? (
    <>
      <Notice error>{mutation.error}</Notice>
      <div className="support-detail-layout">
        <section
          className="support-detail-column"
          aria-label="Ticket details and management"
        >
          {details}
          {management}
        </section>
        <section
          className="support-conversation-column"
          aria-label="Ticket messages and reply"
        >
          {conversation}
          <History events={record.history} />
        </section>
      </div>
    </>
  ) : (
    <>
      {showConfirmation && (
        <div className="support-ticket-confirmation" role="status">
          <CheckCircle2 size={19} aria-hidden="true" />
          Ticket submitted successfully
        </div>
      )}
      {details}
      {conversation}
      <Notice error>{mutation.error}</Notice>
    </>
  );
}
export function SupportPage({ admin = true, accountUpdate = false, clearAccountUpdate }) {
  const [selected, setSelected] = useState(null),
    [creating, setCreating] = useState(false),
    [revision, setRevision] = useState(0);
  const changed = () => setRevision((v) => v + 1);
  const updatingAccount = !admin && accountUpdate;
  const closeCreate = () => {
    setCreating(false);
    if (updatingAccount) clearAccountUpdate?.();
  };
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
        <div className="support-header-action">
          <Button primary onClick={() => setCreating(true)}>
            <Plus size={16} />
            New ticket
          </Button>
        </div>
      }
    >
      {!admin && <CustomerSupportContact />}
      {admin ? (
        <SupportQueue
          revision={revision}
          onRow={(row) => setSelected({ id: row.id, created: false })}
        />
      ) : (
        <List
          path="/support"
          isAdmin={admin}
          statuses={statuses}
          revision={revision}
          searchLabel="Ticket or request ID"
          onRow={(row) => setSelected({ id: row.id, created: false })}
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
      )}
      {(creating || updatingAccount) && (
        <TicketCreate
          key={updatingAccount ? "account-update" : "general"}
          admin={admin}
          accountUpdate={updatingAccount}
          close={closeCreate}
          done={(ticket) => {
            closeCreate();
            changed();
            setSelected({ id: ticket.id, created: !admin });
          }}
        />
      )}
      {selected && (
        <TicketDetail
          key={selected.id}
          entity={selected.id}
          justCreated={selected.created}
          admin={admin}
          close={() => setSelected(null)}
          changed={changed}
        />
      )}
    </Page>
  );
}
export function CustomerSupportPage() {
  const [params, setParams] = useSearchParams();
  const accountUpdate = params.get("intent") === "account-update";
  function clearAccountUpdate() {
    const next = new URLSearchParams(params);
    next.delete("intent");
    setParams(next, { replace: true });
  }
  return <SupportPage admin={false} accountUpdate={accountUpdate} clearAccountUpdate={clearAccountUpdate} />;
}
