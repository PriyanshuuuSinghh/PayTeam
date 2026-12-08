import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { readDmtPayout } from "./dmtApi";
import { dmtInvoiceMessage, dmtInvoiceStatus } from "./dmtInvoice";

export default function DmtPayoutInvoicePage() {
  const [params] = useSearchParams();
  const payoutId = params.get("payoutId");
  const [payout, setPayout] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async signal => {
    if (!payoutId || !/^\d+$/.test(payoutId)) {
      setError("A valid payout reference is required.");
      return;
    }
    setBusy(true);
    setError("");
    try { setPayout(await readDmtPayout(payoutId, signal)); }
    catch (failure) {
      if (!signal?.aborted) setError(failure?.response?.data?.message || "The payout record could not be loaded.");
    } finally { if (!signal?.aborted) setBusy(false); }
  }, [payoutId]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return <main className="gw-panel mx-auto max-w-2xl space-y-4 p-5">
    <Link to="/user/payments/dmt" className="ptg-pill inline-block">Back to payout</Link>
    <h1 className="text-xl font-semibold">Payout invoice</h1>
    {busy && <p role="status">Loading payout status…</p>}
    {error && <p role="alert">{error}</p>}
    {payout && <section className="space-y-3" aria-label="Payout details">
      <p className="font-semibold" role="status">Status: {dmtInvoiceStatus(payout)}</p>
      <p>{dmtInvoiceMessage(payout)}</p>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <dt>PayTeam reference</dt><dd className="break-all">{payout.payoutId}</dd>
        <dt>Provider request ID</dt><dd className="break-all">{payout.request_id}</dd>
        <dt>Transfer amount</dt><dd>₹{payout.amount}</dd>
        {payout.totalDebit != null && <><dt>Wallet debit</dt><dd>₹{payout.totalDebit}</dd></>}
      </dl>
      {payout.reconciliation_required && <p>PayTeam is reconciling this transfer. Please do not submit it again.</p>}
      <button className="ptg-pill" type="button" disabled={busy} onClick={() => void load()}>Refresh status</button>
      {dmtInvoiceStatus(payout) !== "SUCCESS" && <p className="text-sm">This invoice is not proof of a completed transfer.</p>}
    </section>}
  </main>;
}
