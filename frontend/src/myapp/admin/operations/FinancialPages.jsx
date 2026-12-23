import { useState } from "react";
import { ClipboardList, Plus, RotateCcw, Search } from "lucide-react";
import DmtPayoutReconciliationPage from "../components/DmtPayoutReconciliationPage";
import { amount, date, label, toPaise } from "./model";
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
  Tabs,
} from "./OperationsUI";
import { useMutation, useOperations } from "./hooks";
const statuses = ["OPEN", "IN_REVIEW", "RESOLVED", "REJECTED"];
const services = ["PG", "PAYOUT", "BBPS"];
const columns = [
  { name: "Case", render: (r) => <strong>#{r.id}</strong> },
  { name: "Customer", render: (r) => `#${r.customerId}` },
  {
    name: "Transaction",
    render: (r) => (
      <span className="ops-cell-wrap">
        <strong>{r.requestId}</strong>
        <small>{label(r.service)}</small>
      </span>
    ),
  },
  { name: "Amount", render: (r) => amount(r.amountPaise) },
  { name: "Status", render: (r) => <Badge value={r.status} /> },
  {
    name: "Outcome",
    render: (r) => (r.resolution ? <Badge value={r.resolution} /> : "—"),
  },
  { name: "Created (IST)", render: (r) => date(r.createdAt) },
];
function FinancialCreate({ path, close, done, seed }) {
  const [service, setService] = useState(seed?.service ?? "PG"),
    [requestId, setRequest] = useState(seed?.requestId ?? ""),
    [reason, setReason] = useState(""),
    [preview, setPreview] = useState(seed ?? null);
  const lookup = useMutation(),
    save = useMutation();
  function clear() {
    setPreview(null);
    lookup.clear();
  }
  function search() {
    void lookup.run(
      () =>
        readOperations("/financial/lookup", { service, requestId }, undefined),
      setPreview,
    );
  }
  const busy = lookup.busy || save.busy;
  return (
    <Dialog title="Open a review case" close={close} busy={busy}>
      <form
        className="ops-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (preview)
            void save.run(
              () =>
                writeOperations(path, {
                  service,
                  requestId: preview.requestId,
                  reason,
                }),
              done,
            );
        }}
      >
        <Field label="Service">
          <Select
            value={service}
            options={services}
            disabled={busy}
            onChange={(e) => {
              clear();
              setService(e.target.value);
            }}
          />
        </Field>
        <Field label="PayTeam request ID">
          <input
            value={requestId}
            onChange={(e) => {
              clear();
              setRequest(e.target.value);
            }}
            required
            maxLength={64}
            disabled={busy}
          />
        </Field>
        <Button onClick={search} disabled={busy || !requestId.trim()}>
          <Search size={15} />
          {lookup.busy ? "Checking…" : "Find transaction"}
        </Button>
        <Notice error>{lookup.error}</Notice>
        {preview && (
          <Details
            items={[
              ["Customer", `#${preview.customerId}`],
              ["Original amount", amount(preview.amountPaise)],
              [
                "Platform status",
                <Badge key="platform-status" value={preview.status} />,
              ],
              ["Request", preview.requestId],
            ]}
          />
        )}
        <Field label="Reason for review">
          <textarea
            required
            maxLength={500}
            rows={4}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={busy}
          />
        </Field>
        <Notice>
          This opens a review record only. It does not initiate a payment,
          refund or wallet adjustment.
        </Notice>
        <Notice error>{save.error}</Notice>
        <div className="ops-form-actions">
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            primary
            disabled={busy || !preview || !reason.trim()}
          >
            {save.busy ? "Saving…" : "Open case"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
function FinancialReview({ path, entity, close, done, refund }) {
  const detail = useOperations(`${path}/${entity}`);
  const mutation = useMutation();
  return (
    <Dialog title={`Review case #${entity}`} close={close} busy={mutation.busy}>
      <ReadState result={detail}>
        {(record) => (
          <FinancialReviewForm
            key={record.revision}
            record={record}
            refund={refund}
            mutation={mutation}
            save={(body) =>
              mutation.run(
                () =>
                  writeOperations(`${path}/${entity}`, body, {
                    method: "patch",
                  }),
                done,
              )
            }
          />
        )}
      </ReadState>
    </Dialog>
  );
}
function FinancialReviewForm({ record, refund, mutation, save }) {
  const initial =
    record.status === "OPEN"
      ? "REVIEW"
      : refund
        ? "RECORD_EXTERNAL_REFUND"
        : "COMPARE";
  const [action, setAction] = useState(initial),
    [note, setNote] = useState(""),
    [evidence, setEvidence] = useState(""),
    [observed, setObserved] = useState(""),
    [provider, setProvider] = useState(refund ? "REFUNDED" : "SUCCESS"),
    [checked, setChecked] = useState(false),
    [localError, setLocalError] = useState("");
  const closed = ["RESOLVED", "REJECTED"].includes(record.status),
    needsEvidence = action !== "REVIEW",
    needsAmount = needsEvidence && action !== "REJECT";
  const actions = [
    ...(record.status === "OPEN" ? [["REVIEW", "Begin review"]] : []),
    ...(refund
      ? [
          ["RECORD_EXTERNAL_REFUND", "Record externally confirmed refund"],
          ["REJECT", "Reject refund request"],
        ]
      : [["COMPARE", "Compare provider observation"]]),
  ];
  function submit(e) {
    e.preventDefault();
    setLocalError("");
    try {
      const body = { revision: record.revision, action, note };
      if (needsEvidence) body.evidenceReference = evidence;
      if (needsAmount) {
        body.observedAmountPaise = toPaise(observed);
        body.observedStatus = provider;
      }
      if (needsEvidence && !checked) return;
      void save(body);
    } catch (error) {
      setLocalError(error.message);
    }
  }
  return (
    <>
      <Details
        items={[
          ["Transaction", record.requestId],
          ["Customer", `#${record.customerId}`],
          ["Service", label(record.service)],
          ["Platform amount", amount(record.amountPaise)],
          [
            "Platform status",
            <Badge key="platform-status" value={record.platformStatus} />,
          ],
          ["Case status", <Badge key="case-status" value={record.status} />],
          ["Opened", date(record.createdAt)],
        ]}
      />
      <section>
        <h3 className="ops-section-heading">Reason</h3>
        <p
          className="ops-muted"
          style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
        >
          {record.reason}
        </p>
      </section>
      {closed ? (
        <Details
          items={[
            ["Outcome", label(record.resolution)],
            ["Evidence", record.evidenceReference],
            ["Observed amount", amount(record.observedAmountPaise)],
            ["Provider observation", label(record.observedStatus)],
          ]}
        />
      ) : (
        <form className="ops-form" onSubmit={submit}>
          <Field label="Action">
            <Select
              options={actions}
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setChecked(false);
              }}
              disabled={mutation.busy}
            />
          </Field>
          {needsEvidence && (
            <Field label="Verified provider / evidence reference">
              <input
                required
                maxLength={128}
                value={evidence}
                onChange={(e) => {
                  setEvidence(e.target.value);
                  setChecked(false);
                }}
                disabled={mutation.busy}
              />
            </Field>
          )}
          {needsAmount && (
            <div className="ops-form-grid">
              <Field
                label={
                  refund
                    ? "External refund amount (₹)"
                    : "Provider transaction amount (₹)"
                }
              >
                <input
                  inputMode="decimal"
                  value={observed}
                  required
                  onChange={(e) => {
                    setObserved(e.target.value);
                    setChecked(false);
                  }}
                  disabled={mutation.busy}
                />
              </Field>
              <Field label="Provider status">
                <Select
                  options={
                    refund ? ["REFUNDED"] : ["SUCCESS", "FAILED", "PENDING"]
                  }
                  value={provider}
                  onChange={(e) => {
                    setProvider(e.target.value);
                    setChecked(false);
                  }}
                  disabled={mutation.busy}
                />
              </Field>
            </div>
          )}
          <Field label="Review note">
            <textarea
              rows={4}
              required
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={mutation.busy}
            />
          </Field>
          {needsEvidence && (
            <label className="ops-check">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
                required
                disabled={mutation.busy}
              />
              I have independently checked the evidence. Saving this record does
              not move money or resolve the underlying ledger discrepancy.
            </label>
          )}
          <Notice error>{localError || mutation.error}</Notice>
          <div className="ops-form-actions">
            <Button
              type="submit"
              primary
              disabled={
                mutation.busy || !note.trim() || (needsEvidence && !checked)
              }
            >
              {mutation.busy ? "Saving…" : "Save review"}
            </Button>
          </div>
        </form>
      )}
      <History events={record.history} />
    </>
  );
}
export function FinancialPage({ refund = false }) {
  const path = refund ? "/refunds" : "/reconciliation";
  const [tab, setTab] = useState(refund ? "cases" : "dmt"),
    [selected, setSelected] = useState(null),
    [creating, setCreating] = useState(false),
    [seed, setSeed] = useState(null),
    [revision, setRevision] = useState(0),
    [notice, setNotice] = useState("");
  const close = () => {
    setSelected(null);
    setCreating(false);
    setSeed(null);
  };
  function done() {
    close();
    setRevision((v) => v + 1);
    setNotice("Case saved.");
  }
  return (
    <Page
      title={refund ? "Refunds" : "Reconciliation"}
      icon={refund ? RotateCcw : ClipboardList}
      description={
        refund
          ? "Review refund cases and confirmed wallet releases."
          : "Compare provider evidence and reconcile unresolved payouts."
      }
      action={
        tab === "cases" && (
          <Button primary onClick={() => setCreating(true)}>
            <Plus size={17} />
            New case
          </Button>
        )
      }
    >
      <Tabs
        items={
          refund
            ? [
                ["cases", "Refund cases"],
                ["releases", "Wallet releases"],
              ]
            : [
                ["dmt", "DMT settlement queue"],
                ["flagged", "Flagged transactions"],
                ["cases", "Provider comparison cases"],
              ]
        }
        value={tab}
        onChange={(key) => {
          setTab(key);
          setNotice("");
        }}
      />
      <Notice>{notice}</Notice>
      {tab === "dmt" ? (
        <DmtPayoutReconciliationPage embedded />
      ) : tab === "flagged" ? (
        <>
          <Notice>
            These transactions are marked for reconciliation by the existing
            payment engines. A flag is not proof of a discrepancy or fraud.
          </Notice>
          <List
            key="flagged"
            path="/reconciliation/flagged"
            statuses={[
              "INITIATED",
              "PENDING",
              "UNKNOWN",
              "SUCCESS",
              "FAILED",
              "CANCELLED",
              "REVERSED",
            ]}
            revision={revision}
            metrics={[
              {
                name: "Awaiting confirmation",
                statuses: ["INITIATED", "PENDING", "UNKNOWN"],
              },
              {
                name: "Failed or cancelled",
                statuses: ["FAILED", "CANCELLED"],
              },
              { name: "Other flagged", statuses: ["SUCCESS", "REVERSED"] },
            ]}
            onRow={(row) => {
              if (row.caseId) setSelected(row.caseId);
              else {
                setSeed(row);
                setCreating(true);
              }
            }}
            columns={[
              {
                name: "Transaction",
                render: (r) => (
                  <span className="ops-cell-wrap">
                    <strong>{r.requestId}</strong>
                    <small>{label(r.service)}</small>
                  </span>
                ),
              },
              { name: "Customer", render: (r) => `#${r.customerId}` },
              { name: "Provider amount", render: (r) => amount(r.amountPaise) },
              {
                name: "Platform status",
                render: (r) => <Badge value={r.status} />,
              },
              {
                name: "Case",
                render: (r) => (r.caseId ? `#${r.caseId}` : "Not opened"),
              },
              { name: "Created (IST)", render: (r) => date(r.createdAt) },
            ]}
          />
        </>
      ) : tab === "releases" ? (
        <>
          <Notice>
            These are confirmed credits releasing an existing payout hold, not
            provider refunds.
          </Notice>
          <List
            key="releases"
            path="/refunds/wallet-releases"
            statuses={["RELEASED"]}
            metrics={[{ name: "Wallet releases", statuses: ["RELEASED"] }]}
            columns={[
              { name: "Ledger entry", render: (r) => `#${r.id}` },
              { name: "Request", render: (r) => r.requestId },
              { name: "Customer", render: (r) => `#${r.customerId}` },
              { name: "Released amount", render: (r) => amount(r.amountPaise) },
              { name: "Status", render: (r) => <Badge value={r.status} /> },
              { name: "Recorded (IST)", render: (r) => date(r.createdAt) },
            ]}
          />
        </>
      ) : (
        <List
          key="cases"
          path={path}
          statuses={statuses}
          columns={columns}
          revision={revision}
          onRow={(row) => setSelected(row.id)}
          metrics={[
            { name: "Open cases", statuses: ["OPEN"] },
            { name: "Under review", statuses: ["IN_REVIEW"] },
            { name: "Closed reviews", statuses: ["RESOLVED", "REJECTED"] },
          ]}
        />
      )}
      {creating && (
        <FinancialCreate path={path} close={close} done={done} seed={seed} />
      )}
      {selected && (
        <FinancialReview
          path={path}
          entity={selected}
          close={close}
          done={done}
          refund={refund}
        />
      )}
    </Page>
  );
}
export function RefundsPage() {
  return <FinancialPage refund />;
}
export function ReconciliationPage() {
  return <FinancialPage />;
}
