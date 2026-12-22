import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Bell,
  ClipboardList,
  KeyRound,
  MailPlus,
  Settings,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { date, label, formatCount } from "./model";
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
  Tabs,
} from "./OperationsUI";
import { useMutation, useOperations } from "./hooks";
const riskStatuses = [
  "UNREVIEWED",
  "OPEN",
  "IN_REVIEW",
  "ESCALATED",
  "RESOLVED",
  "DISMISSED",
];
const severity = ["INFO", "IMPORTANT", "URGENT"];
const riskColumns = [
  { name: "Alert", render: (r) => `#${r.id}` },
  {
    name: "Customer / account",
    render: (r) => (r.customerId ? `#${r.customerId}` : "Not identified"),
  },
  {
    name: "Detection signal",
    render: (r) => (
      <span className="ops-cell-wrap">
        {r.reason}
        <small>
          {r.device} · {r.browser}
        </small>
      </span>
    ),
  },
  {
    name: "Login outcome",
    render: (r) => <Badge value={r.loginStatus.toUpperCase()} />,
  },
  { name: "Investigation", render: (r) => <Badge value={r.status} /> },
  { name: "Detected (IST)", render: (r) => date(r.createdAt) },
];
function BroadcastDialog({ close, done }) {
  const mutation = useMutation(),
    [clientKey] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [level, setLevel] = useState("INFO"),
    [audience, setAudience] = useState("CUSTOMER"),
    [customer, setCustomer] = useState(""),
    [checked, setChecked] = useState(false);
  return (
    <Dialog
      title="Publish in-app notification"
      close={close}
      busy={mutation.busy}
    >
      <form
        className="ops-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (checked)
            void mutation.run(
              () =>
                writeOperations("/notifications", {
                  clientKey,
                  title,
                  body,
                  severity: level,
                  audience,
                  customerId: audience === "CUSTOMER" ? customer : null,
                }),
              done,
            );
        }}
      >
        <Field label="Title">
          <input
            required
            maxLength={120}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setChecked(false);
            }}
            disabled={mutation.busy}
          />
        </Field>
        <Field label="Message">
          <textarea
            required
            rows={5}
            maxLength={1000}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              setChecked(false);
            }}
            disabled={mutation.busy}
          />
        </Field>
        <div className="ops-form-grid">
          <Field label="Severity">
            <Select
              options={severity}
              value={level}
              onChange={(e) => {
                setLevel(e.target.value);
                setChecked(false);
              }}
              disabled={mutation.busy}
            />
          </Field>
          <Field label="Audience">
            <Select
              options={["CUSTOMER", "ALL_ACTIVE"]}
              value={audience}
              onChange={(e) => {
                setAudience(e.target.value);
                setChecked(false);
              }}
              disabled={mutation.busy}
            />
          </Field>
        </div>
        {audience === "CUSTOMER" && (
          <Field label="Customer ID">
            <input
              required
              inputMode="numeric"
              pattern="[1-9][0-9]{0,19}"
              value={customer}
              onChange={(e) => {
                setCustomer(e.target.value);
                setChecked(false);
              }}
              disabled={mutation.busy}
            />
          </Field>
        )}
        <Notice>
          Messages are published in the customer's PayTeam inbox. This does not
          send SMS, email or push notifications.
        </Notice>
        <label className="ops-check">
          <input
            type="checkbox"
            checked={checked}
            required
            onChange={(e) => setChecked(e.target.checked)}
            disabled={mutation.busy}
          />
          I have reviewed the content and selected audience. Published messages
          cannot be edited.
        </label>
        <Notice error>{mutation.error}</Notice>
        <div className="ops-form-actions">
          <Button onClick={close} disabled={mutation.busy}>
            Cancel
          </Button>
          <Button primary type="submit" disabled={mutation.busy || !checked}>
            {mutation.busy ? "Publishing…" : "Publish"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
export function NotificationsPage() {
  const [tab, setTab] = useState("broadcasts"),
    [creating, setCreating] = useState(false),
    [selected, setSelected] = useState(null),
    [revision, setRevision] = useState(0),
    [notice, setNotice] = useState("");
  return (
    <Page
      title="Notifications"
      icon={Bell}
      description="Manage in-app announcements and review system-generated security alerts."
      action={
        tab === "broadcasts" && (
          <Button primary onClick={() => setCreating(true)}>
            <MailPlus size={16} />
            New notification
          </Button>
        )
      }
    >
      <Tabs
        items={[
          ["broadcasts", "Broadcast history"],
          ["alerts", "System alerts"],
        ]}
        value={tab}
        onChange={setTab}
      />
      <Notice>{notice}</Notice>
      {tab === "alerts" ? (
        <>
          <section className="pt-panel ops-section">
            <h2>Operational alerts</h2>
            <div className="ops-links">
              <Link className="ops-link" to="/admin/risk">
                <ShieldAlert size={17} />
                Investigate flagged login activity
              </Link>
              <Link className="ops-link" to="/admin/reconciliation">
                <ClipboardList size={17} />
                Check unresolved payout queue
              </Link>
            </div>
          </section>
          <List
            key="alerts"
            path="/risk"
            statuses={riskStatuses}
            columns={riskColumns}
            searchLabel="Alert, case or customer ID"
            metrics={[
              { name: "Unreviewed", statuses: ["UNREVIEWED"] },
              { name: "Investigating", statuses: ["OPEN", "IN_REVIEW"] },
              { name: "Escalated", statuses: ["ESCALATED"] },
            ]}
          />
        </>
      ) : (
        <List
          key="broadcasts"
          path="/notifications"
          statuses={severity}
          revision={revision}
          searchLabel="Notification or targeted customer ID"
          onRow={setSelected}
          columns={[
            {
              name: "Notification",
              render: (r) => (
                <span className="ops-cell-wrap">
                  <strong>{r.title}</strong>
                  <small>#{r.id}</small>
                </span>
              ),
            },
            {
              name: "Audience",
              render: (r) =>
                r.customerId ? `Customer #${r.customerId}` : label(r.audience),
            },
            { name: "Severity", render: (r) => <Badge value={r.severity} /> },
            { name: "Published", render: (r) => formatCount(r.recipients) },
            { name: "Read", render: (r) => formatCount(r.readCount) },
            { name: "Created (IST)", render: (r) => date(r.createdAt) },
          ]}
        />
      )}
      {creating && (
        <BroadcastDialog
          close={() => setCreating(false)}
          done={(r) => {
            setCreating(false);
            setRevision((v) => v + 1);
            setNotice(
              `Notification published to ${formatCount(r.recipients)} in-app recipients.`,
            );
          }}
        />
      )}
      {selected && (
        <Dialog title={selected.title} close={() => setSelected(null)}>
          <Details
            items={[
              ["Notification", `#${selected.id}`],
              [
                "Audience",
                selected.customerId
                  ? `Customer #${selected.customerId}`
                  : label(selected.audience),
              ],
              ["Severity", <Badge key="severity" value={selected.severity} />],
              ["Published recipients", formatCount(selected.recipients)],
              ["Read", formatCount(selected.readCount)],
              ["Published (IST)", date(selected.createdAt)],
            ]}
          />
          <div className="ops-message">
            <p>{selected.body}</p>
          </div>
        </Dialog>
      )}
    </Page>
  );
}
export function CustomerNotificationsPage() {
  const [revision, setRevision] = useState(0),
    [selected, setSelected] = useState(null);
  const mutation = useMutation();
  return (
    <Page
      title="Notifications"
      icon={Bell}
      description="Important messages and updates from PayTeam."
    >
      <List
        path="/notifications"
        isAdmin={false}
        statuses={["UNREAD", "READ"]}
        revision={revision}
        searchLabel="Notification ID"
        onRow={setSelected}
        metrics={[
          { name: "Unread", statuses: ["UNREAD"] },
          { name: "Read", statuses: ["READ"] },
        ]}
        columns={[
          {
            name: "Message",
            render: (r) => (
              <span className="ops-cell-wrap">
                <strong>{r.title}</strong>
                <small>
                  {r.body.slice(0, 120)}
                  {r.body.length > 120 ? "…" : ""}
                </small>
              </span>
            ),
          },
          { name: "Severity", render: (r) => <Badge value={r.severity} /> },
          { name: "Status", render: (r) => <Badge value={r.status} /> },
          { name: "Published (IST)", render: (r) => date(r.createdAt) },
        ]}
      />
      {selected && (
        <Dialog
          title={selected.title}
          close={() => {
            setSelected(null);
            mutation.clear();
          }}
          busy={mutation.busy}
        >
          <Details
            items={[
              ["Severity", <Badge key="severity" value={selected.severity} />],
              ["Published", date(selected.createdAt)],
              ["Status", <Badge key="status" value={selected.status} />],
            ]}
          />
          <div className="ops-message">
            <p>{selected.body}</p>
          </div>
          <Notice error>{mutation.error}</Notice>
          {selected.status === "UNREAD" && (
            <Button
              primary
              disabled={mutation.busy}
              onClick={() =>
                void mutation.run(
                  () =>
                    writeOperations(
                      `/notifications/${selected.id}/read`,
                      {},
                      { isAdmin: false },
                    ),
                  () => {
                    setSelected((old) => ({ ...old, status: "READ" }));
                    setRevision((v) => v + 1);
                  },
                )
              }
            >
              {mutation.busy ? "Saving…" : "Mark as read"}
            </Button>
          )}
        </Dialog>
      )}
    </Page>
  );
}
function RiskReview({ entity, close, done }) {
  const detail = useOperations(`/risk/${entity}`),
    mutation = useMutation();
  return (
    <Dialog
      title={`Investigate alert #${entity}`}
      close={close}
      busy={mutation.busy}
    >
      <ReadState result={detail}>
        {(record) => (
          <RiskForm
            key={record.revision ?? "new"}
            record={record}
            mutation={mutation}
            done={done}
          />
        )}
      </ReadState>
    </Dialog>
  );
}
function RiskForm({ record, mutation, done }) {
  const [status, setStatus] = useState(
      record.status === "UNREVIEWED"
        ? "OPEN"
        : record.status === "IN_REVIEW"
          ? "ESCALATED"
          : "IN_REVIEW",
    ),
    [note, setNote] = useState("");
  const closed = ["RESOLVED", "DISMISSED"].includes(record.status);
  return (
    <>
      <Details
        items={[
          ["Alert", `#${record.id}`],
          [
            "Account",
            record.customerId ? `#${record.customerId}` : "Not identified",
          ],
          ["Signal", record.reason],
          ["Device", record.device],
          ["Browser", record.browser],
          ["Occurred (IST)", date(record.createdAt)],
          ["Status", <Badge key="status" value={record.status} />],
        ]}
      />
      <Notice>
        A signal is not proof of fraud. Investigate before restricting any
        customer account.
      </Notice>
      {record.customerId && (
        <Link className="ops-link" to={`/admin/users/${record.customerId}`}>
          Open account profile and existing account controls
        </Link>
      )}
      {!closed && (
        <form
          className="ops-form"
          onSubmit={(e) => {
            e.preventDefault();
            void mutation.run(
              () =>
                writeOperations(
                  `/risk/${record.id}`,
                  { revision: record.revision ?? null, status, note },
                  { method: "patch" },
                ),
              done,
            );
          }}
        >
          <Field label="Investigation status">
            <Select
              options={
                record.status === "UNREVIEWED"
                  ? [["OPEN", "Open investigation"]]
                  : ["IN_REVIEW", "ESCALATED", "RESOLVED", "DISMISSED"].filter(
                      (value) => value !== record.status,
                    )
              }
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <Field label="Investigation note">
            <textarea
              rows={4}
              required
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <Notice error>{mutation.error}</Notice>
          <div className="ops-form-actions">
            <Button
              primary
              type="submit"
              disabled={mutation.busy || !note.trim()}
            >
              {mutation.busy ? "Saving…" : "Save investigation"}
            </Button>
          </div>
        </form>
      )}
      <History events={record.history} />
    </>
  );
}
export function RiskPage() {
  const [selected, setSelected] = useState(null),
    [revision, setRevision] = useState(0),
    [notice, setNotice] = useState("");
  return (
    <Page
      title="Risk & Fraud"
      icon={ShieldAlert}
      description="Investigate rule-based login signals from PayTeam security logs."
    >
      <Notice>{notice}</Notice>
      <List
        path="/risk"
        statuses={riskStatuses}
        columns={riskColumns}
        revision={revision}
        onRow={(r) => setSelected(r.id)}
        searchLabel="Alert, case or customer ID"
        metrics={[
          { name: "Unreviewed", statuses: ["UNREVIEWED"] },
          {
            name: "Under investigation",
            statuses: ["OPEN", "IN_REVIEW", "ESCALATED"],
          },
          { name: "Closed", statuses: ["RESOLVED", "DISMISSED"] },
        ]}
      />
      {selected && (
        <RiskReview
          entity={selected}
          close={() => setSelected(null)}
          done={() => {
            setSelected(null);
            setRevision((v) => v + 1);
            setNotice("Investigation saved.");
          }}
        />
      )}
    </Page>
  );
}
function SettingsForm({ record, replace, notice, setNotice }) {
  const mutation = useMutation();
  const names = [
    "supportEmail",
    "supportPhone",
    "supportHours",
    "supportNotice",
  ];
  const [draft, setDraft] = useState(() =>
    Object.fromEntries(names.map((name) => [name, record[name] ?? ""])),
  );
  const changed = names.some(
    (name) => (draft[name] ?? "") !== (record[name] ?? ""),
  );
  function edit(name, value) {
    setNotice("");
    setDraft((old) => ({ ...old, [name]: value }));
  }
  return (
    <section className="pt-panel ops-section">
      <h2>Customer support details</h2>
      <p className="ops-muted">Published on the customer support page.</p>
      <form
        className="ops-form"
        onSubmit={(e) => {
          e.preventDefault();
          void mutation.run(
            () =>
              writeOperations(
                "/settings",
                { revision: record.revision, ...draft },
                { method: "patch" },
              ),
            (value) => {
              replace(value);
              setNotice("Settings saved.");
            },
          );
        }}
      >
        <div className="ops-form-grid">
          <Field label="Support email">
            <input
              type="email"
              maxLength={254}
              value={draft.supportEmail}
              onChange={(e) => edit("supportEmail", e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          <Field label="Support phone">
            <input
              type="tel"
              maxLength={24}
              value={draft.supportPhone}
              onChange={(e) => edit("supportPhone", e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
        </div>
        <Field label="Support hours">
          <input
            maxLength={160}
            value={draft.supportHours}
            onChange={(e) => edit("supportHours", e.target.value)}
            disabled={mutation.busy}
          />
        </Field>
        <Field label="Support notice">
          <textarea
            rows={5}
            maxLength={500}
            value={draft.supportNotice}
            onChange={(e) => edit("supportNotice", e.target.value)}
            disabled={mutation.busy}
          />
        </Field>
        <Notice error>{mutation.error}</Notice>
        <Notice>{notice}</Notice>
        <div className="ops-form-actions">
          <Button
            disabled={mutation.busy || !changed}
            onClick={() =>
              setDraft(
                Object.fromEntries(
                  names.map((name) => [name, record[name] ?? ""]),
                ),
              )
            }
          >
            Discard
          </Button>
          <Button primary type="submit" disabled={mutation.busy || !changed}>
            {mutation.busy ? "Saving…" : "Save settings"}
          </Button>
        </div>
      </form>
      <small className="ops-muted">
        Last updated: {date(record.updatedAt)}
      </small>
      <History events={record.history} />
    </section>
  );
}
export function AdminSettingsPage() {
  const settings = useOperations("/settings");
  const [notice, setNotice] = useState("");
  return (
    <Page
      title="Settings"
      icon={Settings}
      description="Manage customer communication settings and access existing platform controls."
    >
      <div className="ops-settings-grid">
        <ReadState result={settings}>
          {(record) => (
            <SettingsForm
              key={record.revision}
              record={record}
              replace={settings.replaceData}
              notice={notice}
              setNotice={setNotice}
            />
          )}
        </ReadState>
        <section className="pt-panel ops-section">
          <h2>Platform controls</h2>
          <div className="ops-links">
            <Link className="ops-link" to="/admin/schemes">
              <Wallet size={18} />
              Service availability and pricing
            </Link>
            <Link className="ops-link" to="/admin/profile">
              <KeyRound size={18} />
              Admin password and security
            </Link>
            <Link className="ops-link" to="/forgot-password">
              <KeyRound size={18} />
              Password recovery
            </Link>
            <Link className="ops-link" to="/admin/notifications">
              <Bell size={18} />
              Customer announcements
            </Link>
          </div>
          <p className="ops-muted">
            Provider credentials, transaction limits and authentication policies
            stay in secure deployment configuration. Pricing remains in Scheme
            Manager.
          </p>
        </section>
      </div>
    </Page>
  );
}
