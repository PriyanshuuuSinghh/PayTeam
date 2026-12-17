import React, { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";
import { readDmtPayout } from "./dmtApi";
import { dmtInvoiceMessage, dmtInvoiceStatus } from "./dmtInvoice";

export default function DmtPayoutInvoicePage() {
  const [params] = useSearchParams();
  const payoutId = params.get("payoutId");
  const developmentUnfunded = params.get("source") === "development";
  const [payout, setPayout] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    async (signal) => {
      if (!payoutId || !/^\d+$/.test(payoutId)) {
        setError("A valid payout reference is required.");
        return;
      }
      setBusy(true);
      setError("");
      try {
        setPayout(await readDmtPayout(payoutId, signal, developmentUnfunded));
      } catch (failure) {
        if (!signal?.aborted)
          setError(
            failure?.response?.data?.message ||
              "The payout record could not be loaded.",
          );
      } finally {
        if (!signal?.aborted) setBusy(false);
      }
    },
    [payoutId, developmentUnfunded],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <main className="gw-panel mx-auto max-w-2xl space-y-4 p-5">
      <div className="flex items-center gap-3">
        <SeamlessBack to="/user/payments/dmt" label="Back to payout" />
        <h1 className="text-xl font-semibold">Payout invoice</h1>
      </div>
      {busy && <p role="status">Loading payout status…</p>}
      {error && <p role="alert">{error}</p>}
      {payout && (
        <section className="space-y-3" aria-label="Payout details">
          <p className="font-semibold" role="status">
            Status: {dmtInvoiceStatus(payout)}
          </p>
          <p>{dmtInvoiceMessage(payout)}</p>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt>PayTeam reference</dt>
            <dd className="break-all">{payout.payoutId}</dd>
            <dt>Provider request ID</dt>
            <dd className="break-all">{payout.request_id}</dd>
            <dt>Transfer amount</dt>
            <dd>₹{payout.amount}</dd>
            {payout.totalDebit != null && (
              <>
                <dt>
                  {payout.developmentUnfunded
                    ? "Entered amount (historical)"
                    : "Wallet debit"}
                </dt>
                <dd>₹{payout.totalDebit}</dd>
              </>
            )}
            {payout.providerReference && (
              <>
                <dt>Provider transaction ID</dt>
                <dd className="break-all">{payout.providerReference}</dd>
              </>
            )}
            {payout.utr && (
              <>
                <dt>UTR</dt>
                <dd className="break-all">{payout.utr}</dd>
              </>
            )}
          </dl>
          {payout.developmentUnfunded && (
            <p className="text-sm">
              Historical development payout. No PayTeam wallet funds were held
              or debited. The provider may have transferred real funds.
            </p>
          )}
          {payout.reconciliation_required && (
            <p>
              Contact support to confirm the outcome. Do not submit this transfer again.
            </p>
          )}
          <button
            className="ptg-pill"
            type="button"
            disabled={busy}
            onClick={() => void load()}
          >
            Refresh status
          </button>
          {dmtInvoiceStatus(payout) !== "SUCCESS" && (
            <p className="text-sm">
              This invoice is not proof of a completed transfer.
            </p>
          )}
        </section>
      )}
    </main>
  );
}
