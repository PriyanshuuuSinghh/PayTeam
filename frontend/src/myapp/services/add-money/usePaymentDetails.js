import { useEffect, useRef, useState } from "react";
import { getPaymentOverview, getPayment, verifyPayment } from "./payinApi.js";
import { invoiceCanVerify, invoiceIsFinal, invoiceStatus, assertInvoiceResponse, invoiceVerificationRetryAt, invoiceReadDelay } from "./payinInvoice.js";
import { readAttempt } from "./paymentAttempts.js";
import { blocksAutomaticPaymentRetry, paymentErrorMessage as errorText } from "./paymentErrors.js";

// Read invoice/history state only. Payment creation stays in AddMoney.
export function usePaymentDetails({ owner, ownerKey: key, requestId, history, invoiceRoute,
  current, sameSession, lock, remember, setError }) {
  const [data, setData] = useState(null);
  const [overview, setOverview] = useState(null);
  const readRevision = useRef(0);
  const invalidatePendingRead = () => { readRevision.current += 1; };

  useEffect(() => {
    setData(null);
    setOverview(null);
    setError("");
    if (!owner || (!history && !requestId) || (requestId && !invoiceRoute) || (invoiceRoute && !requestId)) return;
    const controller = new AbortController();
    const session = current.current;
    let timer,
      stopped = false,
      waitingForVisibility = false,
      firstRead = true,
      verifyAfter = 0;
    const automaticCheckDeadline = Date.now() + 120_000;
    const active = () => !stopped && sameSession(session);
    async function load() {
      if (!active()) return;
      if (document.visibilityState === "hidden") {
        waitingForVisibility = true;
        return;
      }
      waitingForVisibility = false;
      const revision = readRevision.current;
      const canPublish = () => active() && !lock.current && readRevision.current === revision;
      let again = Boolean(requestId);
      try {
        if (lock.current) return;
        if (!requestId) {
          if (history) {
            const value = await getPaymentOverview(controller.signal);
            if (canPublish()) {
              setOverview(value);
              setError("");
            }
          }
          return;
        }
        let value = await getPayment(requestId, controller.signal);
        if (!canPublish()) return;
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
            if (blocksAutomaticPaymentRetry(failure)) again = false;
            if (canPublish())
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
        if (!canPublish()) return;
        setData((previous) =>
          value.status === "INITIATED" &&
          previous?.request_id === requestId &&
          previous.providerLookup === "NOT_FOUND" &&
          !value.providerLookup
            ? { ...value, providerLookup: "NOT_FOUND" }
            : value,
        );
        setError("");
        const saved = invoiceIsFinal(value) ? readAttempt(key, requestId) : null;
        if (saved?.requestId === requestId) remember(null, saved);
        again = invoiceCanVerify(value) || invoiceStatus(value) === "PENDING";
      } catch (failure) {
        if (blocksAutomaticPaymentRetry(failure)) again = false;
        if (canPublish()) setError(errorText(failure));
      } finally {
        if (active() && again) {
          const delay = invoiceReadDelay(automaticCheckDeadline, firstRead ? verifyAfter : 0);
          if (delay !== null) timer = setTimeout(load, delay);
        }
      }
    }
    function onVisible() {
      if (waitingForVisibility && document.visibilityState === "visible") void load();
    }
    document.addEventListener("visibilitychange", onVisible);
    void load();
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(timer);
      controller.abort();
    };
  }, [owner, requestId, history, invoiceRoute]);
  return { data, setData, overview, invalidatePendingRead };
}
