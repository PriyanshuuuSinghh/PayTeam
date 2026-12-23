import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import api from "../../../api/axios";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { useAuth } from "../../auth/useAuth.js";
import { adminInvoiceDocument, invoiceServiceNames } from "../../reports/reportFormatting.js";
import { ReceiptDocument } from "../../services/add-money/PaymentInvoice.jsx";
import { downloadInvoiceDocument } from "../../services/add-money/downloadReceipt.js";
import "../../services/add-money/addMoney.css";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";

export default function AdminInvoicePage() {
  const [params] = useSearchParams();
  const kind = params.get("kind"), id = params.get("id");
  const { user, sessionTag } = useAuth();
  const valid = Object.hasOwn(invoiceServiceNames, kind) && /^[1-9]\d{0,19}$/.test(id ?? "");
  const receipt = useReadApi({
    key: ["admin-invoice", user?.id, sessionTag, kind, id],
    enabled: valid && Boolean(user?.id),
    load: async ({ signal }) => {
      const { data } = await api.get("/admin/reports/invoice/" + encodeURIComponent(kind) + "/" + encodeURIComponent(id), { signal });
      if (data.data?.id !== id || data.data?.kind !== kind) throw new Error("Invalid invoice");
      return data.data;
    },
  });
  const doc = receipt.data ? adminInvoiceDocument(receipt.data) : null;
  const errorStatus = receipt.error?.response?.status;
  const errorMessage = errorStatus === 404 ? "Invoice not found." :
    [401, 403].includes(errorStatus) ? "You do not have access to this invoice." :
      "Invoice could not be loaded. Reload to try again.";
  const [downloadError, setDownloadError] = useState(false);
  async function download() {
    setDownloadError(false);
    try { await downloadInvoiceDocument(doc, doc.reference); }
    catch { setDownloadError(true); }
  }
  return (
    <div className="pt-pay-workspace">
      <h1 className="ptg-sr">Transaction invoice</h1>
      <nav className="gw-payment-toolbar" aria-label="Invoice navigation">
        <SeamlessBack to="/admin/reports" label="Back to reports" />
        <Link className="ptg-pill" to="/admin/reports">All reports</Link>
      </nav>
      <section className="pt-pay-invoice pt-payment-invoice pt-pay-receipt-shell" aria-busy={receipt.fetching}>
        {!valid && <p role="alert" className="pt-pay-alert">A valid invoice reference is required.</p>}
        {receipt.loading && <p role="status">Loading invoice…</p>}
        {receipt.failed && <p role="alert" className="pt-pay-alert">{errorMessage}</p>}
        {doc && <ReceiptDocument doc={doc} />}
        {downloadError && <p role="alert" className="pt-pay-alert">Invoice could not be downloaded. Please try again or print it.</p>}
        <div className="pt-pay-actions">
          {valid && <button type="button" className="ptg-pill" disabled={receipt.fetching} onClick={() => void receipt.refresh()}>Reload invoice</button>}
          {doc && <>
            <button type="button" className="ptg-pill" disabled={receipt.fetching} onClick={() => void download()}>Download invoice</button>
            <button type="button" className="ptg-pill" onClick={() => window.print()}>Print invoice</button>
          </>}
        </div>
      </section>
    </div>
  );
}
