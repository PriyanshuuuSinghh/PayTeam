import { useState } from "react";
import { Search } from "lucide-react";
import { Button, Details, Dialog, Field, Notice } from "./OperationsUI";
import { useMutation } from "./hooks";
import { amount, label } from "./model";
import { readOperations } from "./operationsApi";
import { submitDmtReconciliation } from "../services/dmtReconciliationApi";
import { canSubmitDmtReconciliation } from "../components/dmtReconciliationForm";

export default function NewRefundDialog({ close, done }) {
  const [requestId, setRequestId] = useState("");
  const [candidate, setCandidate] = useState(null);
  const [reference, setReference] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [checked, setChecked] = useState(false);
  const lookup = useMutation(),
    submit = useMutation();
  const busy = lookup.busy || submit.busy;
  const fields = {
    status: "FAILED",
    requestId: confirmation,
    evidenceReference: reference,
    checked,
  };
  const valid =
    candidate?.source === "WALLET" &&
    canSubmitDmtReconciliation(candidate, fields);
  function reset() {
    setCandidate(null);
    setReference("");
    setConfirmation("");
    setChecked(false);
    lookup.clear();
    submit.clear();
  }
  function find(event) {
    event.preventDefault();
    reset();
    void lookup.run(
      () =>
        readOperations("/refunds/candidate", { requestId: requestId.trim() }),
      setCandidate,
    );
  }
  return (
    <Dialog title="Initiate refund" close={close} busy={busy}>
      <p className="ops-muted">
        Refund an unresolved wallet-funded DMT payout only after verifying its
        definitive failure in the provider dashboard.
      </p>
      <form className="ops-form" onSubmit={find}>
        <Field label="PayTeam transaction ID">
          <input
            required
            maxLength={64}
            value={requestId}
            disabled={busy}
            onChange={(event) => {
              reset();
              setRequestId(event.target.value);
            }}
          />
        </Field>
        <Button type="submit" disabled={busy || !requestId.trim()}>
          <Search size={16} />
          {lookup.busy ? "Checking…" : "Find transaction"}
        </Button>
        <Notice error>{lookup.error}</Notice>
      </form>
      {candidate && (
        <>
          <Details
            items={[
              [
                "Customer",
                `${candidate.customerName || "Customer"} · #${candidate.customerId}`,
              ],
              ["Transaction", candidate.requestId],
              ["Current status", label(candidate.status)],
              ["Provider reference", candidate.providerReference || "—"],
              ["Bank transfer amount", amount(candidate.amountPaise)],
              ["Refund to MAIN wallet", amount(candidate.refundPaise)],
            ]}
          />
          <form
            className="ops-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (valid && !busy)
                void submit.run(
                  () => submitDmtReconciliation(candidate, fields),
                  (result) => done(candidate, result),
                );
            }}
          >
            <Field label="Verified provider failure reference">
              <input
                required
                minLength={8}
                maxLength={128}
                value={reference}
                disabled={busy}
                onChange={(event) => {
                  setReference(event.target.value);
                  setChecked(false);
                }}
              />
            </Field>
            <Field label="Retype PayTeam transaction ID">
              <input
                required
                maxLength={64}
                value={confirmation}
                disabled={busy}
                onChange={(event) => {
                  setConfirmation(event.target.value);
                  setChecked(false);
                }}
              />
            </Field>
            <label className="ops-check">
              <input
                type="checkbox"
                required
                checked={checked}
                disabled={busy}
                onChange={(event) => setChecked(event.target.checked)}
              />
              I verified the matching transfer amount and definitive failed
              outcome on the provider dashboard. This will return the held
              amount to the customer’s MAIN wallet.
            </label>
            <Notice error>{submit.error}</Notice>
            {submit.error && (
              <p className="ops-muted">
                Check the provider and refund history before retrying an
                uncertain result.
              </p>
            )}
            <div className="ops-form-actions">
              <Button onClick={close} disabled={busy}>
                Cancel
              </Button>
              <Button primary type="submit" disabled={!valid || busy}>
                {submit.busy ? "Processing…" : "Confirm refund"}
              </Button>
            </div>
          </form>
        </>
      )}
    </Dialog>
  );
}
