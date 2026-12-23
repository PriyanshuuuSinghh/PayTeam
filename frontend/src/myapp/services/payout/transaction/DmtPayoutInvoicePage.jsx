import { useState } from "react";
import { useReadApi } from "../../../../hooks/useReadApi.js";
import { useAuth } from "../../../auth/useAuth.js";
import { useSearchParams } from "react-router-dom";
import SeamlessBack from "../../../../layout/workspace/SeamlessBack";
import { readDmtPayout } from "../dmtApi";
import { dmtInvoiceDocument } from "./dmtInvoice";
import { ReceiptDocument } from "../../add-money/PaymentInvoice.jsx";
import { downloadInvoiceDocument } from "../../add-money/downloadReceipt.js";
import "../../add-money/addMoney.css";

export default function DmtPayoutInvoicePage() {
  const [params] = useSearchParams();
  const { user, sessionTag } = useAuth();
  const payoutId = params.get("payoutId");
  const developmentUnfunded = params.get("source") === "development";
  const validReference = Boolean(payoutId && /^\d+$/.test(payoutId));
  const receipt = useReadApi({
    key: ["dmt-payout-invoice", user?.id, sessionTag, payoutId, developmentUnfunded],
    enabled: validReference && Boolean(user?.id),
    load: async ({ signal }) => {
      const payout = await readDmtPayout(payoutId, signal, developmentUnfunded);
      if (String(payout?.payoutId) !== payoutId) throw new Error("Invalid payout receipt");
      return payout;
    },
  });
  const doc = receipt.data ? dmtInvoiceDocument(receipt.data, user) : null;
  const [downloadError, setDownloadError] = useState(false);
  async function download() {
    setDownloadError(false);
    try { await downloadInvoiceDocument(doc, doc.reference); }
    catch { setDownloadError(true); }
  }
  return (
    <div className="pt-pay-workspace">
      <h1 className="ptg-sr">Payout payment details</h1>
      <section className="pt-pay-invoice pt-payment-invoice pt-pay-receipt-shell" aria-busy={receipt.fetching}>
        {!validReference && <p role="alert" className="pt-pay-alert">A valid payout reference is required.</p>}
        {receipt.loading && <p role="status">Loading payout invoice…</p>}
        {receipt.failed && <p role="alert" className="pt-pay-alert">The payout record could not be loaded.</p>}
        {doc && <ReceiptDocument doc={doc} />}
        {downloadError && <p role="alert" className="pt-pay-alert">Invoice could not be downloaded. Please try again or print it.</p>}
        <div className="pt-pay-actions">
          {validReference && (!doc || doc.status !== "SUCCESS") && <button type="button" className="pt-pay-primary" disabled={receipt.fetching} onClick={() => void receipt.refresh()}>Refresh status</button>}
          {doc && <>
            <button type="button" className="ptg-pill" disabled={receipt.fetching} onClick={() => void download()}>Download invoice</button>
            <button type="button" className="ptg-pill" onClick={() => window.print()}>Print invoice</button>
          </>}
          <SeamlessBack to="/user/payments/dmt" label="Back to payout" />
        </div>
      </section>
    </div>
  );
}
