import { useEffect, useState } from "react";
import { getKycCapabilities } from "../kycApi.js";

// Read the provider's current availability before enabling verification.
export function useKycCapabilities() {
  const [capabilities, setCapabilities] = useState({});
  const [capabilitiesState, setCapabilitiesState] = useState("loading");
  const [capabilitiesError, setCapabilitiesError] = useState("");
  const [capabilitiesRetry, setCapabilitiesRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let retryTimer;
    setCapabilitiesState("loading");
    setCapabilitiesError("");
    const load = async (attempt = 0) => {
      try {
        const response = await getKycCapabilities(controller.signal);
        if (controller.signal.aborted) return;
        const data = response?.data;
        if (response?.success !== true || !data || typeof data.aadhaar !== "boolean") {
          throw new Error("Invalid capability response");
        }
        setCapabilities(data);
        setCapabilitiesState("ready");
      } catch (error) {
        if (controller.signal.aborted) return;
        const status = error.response?.status;
        if (attempt < 2 && (!status || status >= 500 || status === 429)) {
          retryTimer = setTimeout(() => load(attempt + 1), 1000 * (attempt + 1));
          return;
        }
        setCapabilitiesError(
          status
            ? `Provider settings request failed (HTTP ${status}).`
            : "Could not reach or read the provider settings endpoint.",
        );
        setCapabilitiesState("error");
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(retryTimer);
    };
  }, [capabilitiesRetry]);
  return {
    capabilities,
    capabilitiesState,
    capabilitiesError,
    retryCapabilities: () => setCapabilitiesRetry((value) => value + 1),
  };
}
