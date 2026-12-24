import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import api from "../../../api/axios";
import { getSessionRevision } from "../../../api/sessionState.js";
import { useReadApi } from "../../../hooks/useReadApi.js";
import { useAuth } from "../../auth/useAuth.js";
import { ReceiptDocument } from "../add-money/PaymentInvoice.jsx";
import { downloadInvoiceDocument } from "../add-money/downloadReceipt.js";
import "../add-money/addMoney.css";
import SeamlessBack from "../../../layout/workspace/SeamlessBack";
import { validBbpsReceipt, bbpsInvoiceDocument } from "./bbpsPaymentView.js";
import { BbpsReceiptBanner } from "./BbpsPresentation.jsx";
import "./bbps.css";

export default function BbpsInvoicePage() {
  const [params] = useSearchParams();
  const { user, sessionTag } = useAuth();
  const orderId = params.get("orderId");
  const valid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(orderId ?? "");
  const path = "/bbps/orders/" + encodeURIComponent(orderId ?? "");
  const receipt = useReadApi({
    key: ["bbps-invoice", user?.id, sessionTag, orderId],
    enabled: valid && Boolean(user?.id),
    load: async ({ signal }) => {
      const { data } = await api.get(path, { signal });
      if (!validBbpsReceipt(data.data, orderId)) throw new Error("Invalid receipt");
      return data.data;
    },
  });
  const order = receipt.data;
  const request = useRef(null);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    setChecking(false);
    setNotice("");
    return () => { request.current?.abort(); request.current = null; };
  }, [orderId, user?.id, sessionTag]);
  async function checkStatus() {
    if (!order || request.current || !["PENDING", "FAILED"].includes(order.status)) return;
    const controller = new AbortController();
    request.current = controller;
    const revision = getSessionRevision();
    const current = () => !controller.signal.aborted && revision === getSessionRevision();
    setChecking(true);
    setNotice("");
    try {
      const { data } = await api.post(path + "/status", {}, { signal: controller.signal, timeout: 70000 });
      if (!current()) return;
      if (!validBbpsReceipt(data.data, orderId, order)) throw new Error("Invalid receipt");
      receipt.replaceData(data.data);
    } catch (error) {
      if (current()) {
        if ([401, 403].includes(error?.response?.status)) receipt.replaceData(undefined);
        setNotice("Status could not be checked. Reload the saved invoice to try again.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setChecking(false);
      }
    }
  }
  const doc = order ? bbpsInvoiceDocument(order, user) : null;
  async function download() {
    if (!doc) return;
    setNotice("");
    try {
      await downloadInvoiceDocument(doc, order.orderId);
    } catch {
      setNotice("Invoice could not be downloaded. Please try again or print it.");
    }
  }
  const busy = receipt.fetching || checking;
  return (
    <div className="pt-pay-workspace">
      <h1 className="ptg-sr">BBPS payment details</h1>
      <section className="pt-pay-invoice pt-payment-invoice pt-pay-receipt-shell pt-bbps-invoice" aria-busy={busy}>
        {!valid && <p className="pt-pay-alert" role="alert">A valid BBPS reference is required.</p>}
        {receipt.loading && <p role="status">Loading invoice…</p>}
        {receipt.failed && <p className="pt-pay-alert" role="alert">Invoice could not be loaded.</p>}
        {doc && <ReceiptDocument doc={doc} outcomeBanner={<BbpsReceiptBanner doc={doc} />} />}
        {notice && <p className="pt-pay-alert" role="alert">{notice}</p>}
        <div className="pt-pay-actions">
          {order && ["PENDING", "FAILED"].includes(order.status) &&
            <button type="button" className="pt-pay-primary" disabled={busy} onClick={() => void checkStatus()}>
              {checking ? "Checking status…" : "Check payment status"}
            </button>}
          {valid && (!order || order.status !== "SUCCESS") &&
            <button type="button" className="ptg-pill" disabled={busy} onClick={() => void receipt.refresh()}>Reload invoice</button>}
          {doc && <>
            <button type="button" className="ptg-pill" disabled={busy} onClick={() => void download()}>Download invoice</button>
            <button type="button" className="ptg-pill" onClick={() => window.print()}>Print invoice</button>
          </>}
          <SeamlessBack to="/user/payments/bbps" label="Back to BBPS" />
        </div>
      </section>
    </div>
  );
}
