import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchDmtReconciliationQueue,
  submitDmtReconciliation,
} from "../services/dmtReconciliationApi";
import { canSubmitDmtReconciliation } from "./dmtReconciliationForm";
import { useAuth } from "../../../myapp/auth/useAuth.js";

const emptyFields = {
  status: "",
  evidenceReference: "",
  utr: "",
  requestId: "",
  checked: false,
};
const input =
  "w-full rounded-xl border border-current/20 bg-[var(--payteam-field)] px-3 py-2.5";

export default function DmtPayoutReconciliationPage({ embedded = false } = {}) {
  const Container = embedded ? 'section' : 'main';
  const Heading = embedded ? 'h2' : 'h1';
  const { sessionTag } = useAuth();
  const [rows, setRows] = useState([]);
  const [nextOffset, setNextOffset] = useState(null);
  const [selected, setSelected] = useState(null);
  const [fields, setFields] = useState(emptyFields);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const sequence = useRef(0);
  const load = useCallback(async (offset, signal) => {
    const current = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      const page = await fetchDmtReconciliationQueue(offset, signal);
      if (signal?.aborted || current !== sequence.current) return;
      setRows((previous) =>
        offset === 0 ? page.requests : [...previous, ...page.requests],
      );
      setNextOffset(page.nextOffset);
    } catch (failure) {
      if (!signal?.aborted && current === sequence.current) {
        setError(
          failure?.response?.data?.message ||
            "Payout queue could not be loaded. Try again.",
        );
      }
    } finally {
      if (!signal?.aborted && current === sequence.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const generation = sequence;
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(0, controller.signal);
    });
    return () => {
      generation.current++;
      controller.abort();
    };
  }, [load, revision, sessionTag]);

  function choose(row) {
    setSelected(row);
    setFields(emptyFields);
    setNotice("");
    setError("");
  }
  async function resolve(event) {
    event.preventDefault();
    if (busy || !canSubmitDmtReconciliation(selected, fields)) return;
    setBusy(true);
    setError("");
    try {
      const result = await submitDmtReconciliation(selected, fields);
      setNotice(
        `Request ${result.request_id} recorded as ${result.status}. Customer history and receipt now show the saved outcome.`,
      );
      setSelected(null);
      setFields(emptyFields);
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(
        failure?.response?.data?.message ||
          "Outcome could not be saved. Refresh the queue and check the provider record again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Container className={embedded ? "pt-panel ops-dmt-panel space-y-5" : "gw-panel mx-auto max-w-6xl space-y-5 p-5"}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Heading className="text-xl font-semibold">DMT payout reconciliation</Heading>
          <p className="text-sm">
            Check each request in the NixaSoft dashboard before recording its
            final outcome.
          </p>
        </div>
        <button
          className="ptg-pill"
          type="button"
          disabled={loading || busy}
          onClick={() => {
            setSelected(null);
            setRevision((value) => value + 1);
          }}
        >
          Refresh queue
        </button>
      </header>
      {notice && (
        <p role="status" className="rounded-xl border border-current/15 p-3">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl border border-current/15 p-3">
          {error}
        </p>
      )}
      {loading && <p role="status">Loading unresolved payouts…</p>}
      {!loading && !error && rows.length === 0 && (
        <p>No submitted DMT payouts need reconciliation.</p>
      )}
      {rows.length > 0 && (
        <div
          className="overflow-x-auto"
          role="region"
          aria-label="Unresolved DMT payouts"
          tabIndex={0}
        >
          <table className="w-full min-w-[840px] text-left text-sm">
            <thead>
              <tr>
                <th scope="col">Initiated</th>
                <th scope="col">Funding</th>
                <th scope="col">Request ID</th>
                <th scope="col">Payer ID</th>
                <th scope="col">Bank transfer</th>
                <th scope="col">Entered amount</th>
                <th scope="col">Provider reference</th>
                <th scope="col">Status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={`${row.source}:${row.payoutId}`}
                  className="border-t border-current/15"
                >
                  <td>
                    {row.initiatedAt
                      ? new Date(row.initiatedAt).toLocaleString("en-IN")
                      : "—"}
                  </td>
                  <td>
                    {row.source === "WALLET" ? "Wallet" : "Provider test"}
                  </td>
                  <td className="break-all">{row.requestId}</td>
                  <td>{row.userId}</td>
                  <td>₹{row.amount}</td>
                  <td>₹{row.enteredAmount}</td>
                  <td className="break-all">{row.providerReference || "—"}</td>
                  <td>{row.status}</td>
                  <td>
                    {row.reconciliationAvailable ? (
                      <button
                        type="button"
                        className="ptg-pill"
                        disabled={busy || loading}
                        onClick={() => choose(row)}
                      >
                        Review
                      </button>
                    ) : (
                      "Test mode unavailable"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {nextOffset !== null && (
        <button
          className="ptg-pill"
          type="button"
          disabled={loading || busy}
          onClick={() => void load(nextOffset)}
        >
          Load more
        </button>
      )}
      {selected && (
        <section
          className="rounded-xl border border-current/20 p-4"
          aria-label="Record payout outcome"
        >
          <h2 className="text-lg font-semibold">Confirm provider outcome</h2>
          <p className="text-sm">
            Request {selected.requestId} · ₹{selected.amount} to bank ·{" "}
            {selected.source === "WALLET"
              ? "₹" + selected.enteredAmount + " held from wallet"
              : "development provider test"}
          </p>
          <p className="mt-2 text-sm">
            A matching request ID identifies the transfer. Verify its final
            status and amount on the provider dashboard before saving.
          </p>
          <form className="mt-4 grid gap-3 sm:max-w-lg" onSubmit={resolve}>
            <label>
              Final provider status
              <select
                className={input}
                value={fields.status}
                disabled={busy}
                onChange={(event) =>
                  setFields((previous) => ({
                    ...previous,
                    status: event.target.value,
                  }))
                }
                required
              >
                <option value="">Select the confirmed result</option>
                <option value="SUCCESS">Success</option>
                <option value="FAILED">Failed</option>
              </select>
            </label>
            <label>
              Provider dashboard evidence reference
              <input
                className={input}
                value={fields.evidenceReference}
                maxLength={128}
                disabled={busy}
                onChange={(event) =>
                  setFields((previous) => ({
                    ...previous,
                    evidenceReference: event.target.value,
                  }))
                }
                required
              />
            </label>
            {fields.status === "SUCCESS" && (
              <label>
                UTR
                <input
                  className={input}
                  value={fields.utr}
                  maxLength={64}
                  disabled={busy}
                  onChange={(event) =>
                    setFields((previous) => ({
                      ...previous,
                      utr: event.target.value,
                    }))
                  }
                  required
                />
              </label>
            )}
            <label>
              Type the request ID to confirm
              <input
                className={input}
                value={fields.requestId}
                disabled={busy}
                autoComplete="off"
                onChange={(event) =>
                  setFields((previous) => ({
                    ...previous,
                    requestId: event.target.value,
                  }))
                }
                required
              />
            </label>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={fields.checked}
                disabled={busy}
                onChange={(event) =>
                  setFields((previous) => ({
                    ...previous,
                    checked: event.target.checked,
                  }))
                }
              />
              <span>
                I checked this request ID, transfer amount and final status in
                the provider dashboard.
              </span>
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                className="ptg-pill"
                disabled={busy || !canSubmitDmtReconciliation(selected, fields)}
              >
                {busy ? "Saving outcome…" : "Record final outcome"}
              </button>
              <button
                type="button"
                className="ptg-pill"
                disabled={busy}
                onClick={() => choose(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}
    </Container>
  );
}
