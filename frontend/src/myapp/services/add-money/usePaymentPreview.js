import { useEffect } from "react";
import { previewPayment } from "./payinApi.js";
import { withinAmountLimits } from "./amountOptions.js";
import { blocksAutomaticPaymentRetry, paymentErrorMessage as errorText } from "./paymentErrors.js";

// Fetch only the current selection's quote. Checkout creation remains explicit.
export function usePaymentPreview({
  previewEligible, quoteReady, locked, sessionTag, previewSelectionKey, previewRetry, key,
  current, latestRates, sameSession, lock, ratesBusy, amount, settlementType, gatewayCode,
  selectedMode, setPreviewState, setQuote, setRatesNotice,
}) {
  // Only the current selection may publish a server quote. Never create a
  // payment automatically. Debounce typing and respect the preview cooldown.
  useEffect(() => {
    if (!previewEligible || quoteReady || locked || !sessionTag) return;
    const controller = new AbortController();
    const session = current.current;
    const selection = previewSelectionKey;
    const active = () => {
      const latest = latestRates.current;
      const mode = latest.gateways
        ?.find((item) => item.gatewayCode === latest.gatewayCode && item.available !== false)
        ?.modes.find((item) => item.settlementType === latest.settlementType);
      return (
        !controller.signal.aborted &&
        sameSession(session) &&
        !lock.current &&
        !ratesBusy.current &&
        selection ===
          JSON.stringify([latest.gatewayCode, latest.settlementType, latest.amount, mode ?? null])
      );
    };
    setPreviewState({ key: selection, status: "pending", message: "" });
    let retryTimer;
    async function fetchQuote(retried = false) {
      if (!active()) return;
      try {
        const value = await previewPayment(amount, settlementType, controller.signal, gatewayCode);
        if (!active()) return;
        if (
          value?.gatewayCode !== gatewayCode ||
          value?.settlementType !== settlementType ||
          typeof value.amount !== "string" ||
          !withinAmountLimits(value.amount, selectedMode) ||
          Number(value.amount) !== Number(amount) ||
          typeof value.pricingFingerprint !== "string" ||
          !/^[a-f0-9]{64}$/.test(value.pricingFingerprint) ||
          !Array.isArray(value.methods) ||
          !value.methods.length
        ) {
          throw new Error("Invalid pricing preview");
        }
        setQuote(value);
        setRatesNotice("");
        setPreviewState({ key: selection, status: "ready", message: "", sessionTag });
      } catch (failure) {
        if (!active()) return;
        // A superseded preview may already have consumed the one-second Redis cooldown.
        if (!retried && failure?.response?.status === 429) {
          retryTimer = setTimeout(() => {
            void fetchQuote(true);
          }, 1050);
          return;
        }
        setQuote(null);
        setPreviewState({
          key: selection, status: "error", message: errorText(failure),
          blocked: blocksAutomaticPaymentRetry(failure),
        });
      }
    }
    const timer = setTimeout(() => {
      void fetchQuote();
    }, 250);
    return () => {
      clearTimeout(timer);
      clearTimeout(retryTimer);
      controller.abort();
    };
  }, [previewEligible, quoteReady, locked, sessionTag, previewSelectionKey, previewRetry, key]);
}
