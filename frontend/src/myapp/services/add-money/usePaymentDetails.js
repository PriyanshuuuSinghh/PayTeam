import { useEffect, useState } from "react";
import { getPaymentOverview, getPayment, verifyPayment } from "./payinApi.js";
import { invoiceCanVerify, invoiceIsFinal, invoiceStatus, assertInvoiceResponse, invoiceVerificationRetryAt } from "./payinInvoice.js";
import { readAttempt } from "./paymentAttempts.js";
import { paymentErrorMessage as errorText } from "./paymentErrors.js";

// Read invoice/history state only. Payment creation stays in AddMoney.
export function usePaymentDetails({ owner, ownerKey: key, requestId, history, invoiceRoute,
  current, sameSession, lock, remember, setError }) {
  const [data, setData] = useState(null);
  const [overview, setOverview] = useState(null);

  useEffect(() => {
    setData(null);
    setOverview(null);
    setError("");
    if (!owner || (requestId && !invoiceRoute) || (invoiceRoute && !requestId)) return;
    const controller = new AbortController();
    const session = current.current;
    let timer,
      stopped = false,
      firstRead = true,
      verifyAfter = 0;
    const automaticCheckDeadline = Date.now() + 120_000;
    const active = () => !stopped && sameSession(session);
    async function load() {
      if (!active()) return;
      let again = Boolean(requestId);
      try {
        if (lock.current || document.visibilityState === "hidden") return;
        if (!requestId) {
          if (history) {
            const value = await getPaymentOverview(controller.signal);
            if (active()) {
              setOverview(value);
              setError("");
            }
          }
          return;
        }
        let value = await getPayment(requestId, controller.signal);
        if (!active() || lock.current) return;
        value = assertInvoiceResponse(value, requestId, "Invalid invoice response");
        // Do one immediate provider verification on entry. Afterwards read only the
        // persisted status; the backend worker continues checking without this page.
        if (firstRead && Date.now() >= verifyAfter && invoiceCanVerify(value)) {
          firstRead = false;
          setData(value);
          try {
            value = assertInvoiceResponse(
              await verifyPayment(requestId, controller.signal), requestId, "Invalid verification response"
            );
            verifyAfter = invoiceVerificationRetryAt(value);
            firstRead = verifyAfter > 0;
          } catch (failure) {
            if (active())
              setError(
                failure?.response?.data?.code === "PG5_INITIATION_IN_PROGRESS"
                  ? ""
                  : errorText(failure),
              );
            return;
          }
        }
        // Read-only GET responses do not reset the server's recovery deadline.
        // Do not send verification requests repeatedly while the order is too new.
        if (!active() || lock.current) return;
        setData((previous) =>
          value.status === "INITIATED" &&
          previous?.request_id === requestId &&
          previous.providerLookup === "NOT_FOUND" &&
          !value.providerLookup
            ? { ...value, providerLookup: "NOT_FOUND" }
            : value,
        );
        setError("");
        if (invoiceIsFinal(value) && readAttempt(key, requestId)?.requestId === requestId)
          remember(null);
        again = invoiceCanVerify(value) || invoiceStatus(value) === "PENDING";
      } catch (failure) {
        if (active()) setError(errorText(failure));
      } finally {
        if (active() && again && Date.now() < automaticCheckDeadline) {
          const delay = firstRead && verifyAfter > Date.now()
            ? Math.min(15000, verifyAfter - Date.now())
            : 15000;
          timer = setTimeout(load, Math.max(1, delay));
        }
      }
    }
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [owner, requestId, history, invoiceRoute]);
  return { data, setData, overview };
}
