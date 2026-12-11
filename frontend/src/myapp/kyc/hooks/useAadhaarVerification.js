import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { parseApiError } from "../../../utils/errorHandler";
import { createAadhaarPollingPolicy } from "../utils/aadhaarPolling";
import {
  getKycStatus,
  initiateAadhaarVerification,
  getAadhaarVerificationStatus,
} from "../kycApi.js";

// Owns the DigiLocker popup, provider session, and bounded status checking.
// The server, not the popup, confirms identity verification.
export function useAadhaarVerification({
  capabilities,
  currentStep,
  setFormData,
  setCompletedSteps,
  updateUser,
}) {
  const [authorizationUrl, setAuthorizationUrl] = useState("");

  const pollIntervalRef = useRef(null);
  const aadhaarPopupRef = useRef(null);
  const aadhaarRequestRef = useRef(null);
  const aadhaarStartRef = useRef(null);
  const aadhaarFlowRef = useRef(0);
  const [aadhaarPollingPolicy] = useState(createAadhaarPollingPolicy);

  const closeAadhaarPopup = useCallback(() => {
    const popup = aadhaarPopupRef.current;
    aadhaarPopupRef.current = null;
    try {
      if (popup && !popup.closed) popup.close();
    } catch {
      /* Cross-origin window may be detached. */
    }
  }, []);

  // Step 2 (Aadhaar / DigiLocker) states
  const [digilockerSessionId, setDigilockerSessionId] = useState(null);
  const [otpSent, setOtpSent] = useState(false);
  const [sessionStatus, setSessionStatus] = useState("idle"); // "idle" | "pending" | "processing" | "verified" | "failed" | "expired"
  const [aadhaarErrorMessage, setAadhaarErrorMessage] = useState("");
  const [isInitiatingDigilocker, setIsInitiatingDigilocker] = useState(false);
  const [isCheckingAadhaarStatus, setIsCheckingAadhaarStatus] = useState(false);
  const [aadhaarVerified, setAadhaarVerified] = useState(false);
  const [aadhaarVerifiedData, setAadhaarVerifiedData] = useState({});

  // Synchronize real legal name fetched from UIDAI Aadhaar across entire app state
  const syncAadhaarVerifiedName = useCallback(
    async (directVerifiedName, maskedId, isCurrent = () => true, allowLookup = true) => {
      let finalName = directVerifiedName;
      let verifiedMaskedId = maskedId;

      // The DigiLocker session status confirms completion but does not return
      // the saved Aadhaar mask. Read the authenticated KYC case status instead.
      if (allowLookup && (!verifiedMaskedId || !finalName)) {
        try {
          const kycResponse = await getKycStatus();
          const kycData = kycResponse?.data;
          if (kycData?.hasCase && kycData.completedSteps?.includes(2)) {
            finalName = finalName || kycData.aadhaar?.verifiedName;
            verifiedMaskedId = verifiedMaskedId || kycData.aadhaar?.maskedIdentifier;
          }
        } catch {
          // A display-only lookup must not mark an existing verification failed.
        }
      }

      // Display only the last four digits received from the authenticated API.
      let last4 = "";
      if (verifiedMaskedId) {
        const match = String(verifiedMaskedId).match(/(\d{4})$/);
        if (match) last4 = match[1];
      }
      // Show masked digits only when the authenticated backend returned them;
      // older localStorage entries may contain unverified placeholder digits.
      const formattedMasked = last4 ? `•••• •••• ${last4}` : "—";

      if (!isCurrent()) return;
      setFormData((prev) => ({
        ...prev,
        ...(finalName
          ? {
              fullName: finalName,
            }
          : {}),
        aadhaarNumber: last4 || "",
        aadhaarMasked: formattedMasked,
      }));

      if (finalName) updateUser({ name: finalName });

      setAadhaarVerifiedData({
        verifiedName: finalName || "Verified User",
        maskedIdentifier: formattedMasked,
        last4,
      });

      return finalName;
    },
    [setFormData, updateUser],
  );

  // Polling cleanup helper
  const stopAadhaarPolling = useCallback(() => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
  }, []);

  // One status request at a time, shared by automatic polling and manual refresh.
  // Never infer verification from a popup closing or a browser message.
  const confirmAadhaar = useCallback(
    async (data, flow) => {
      if (flow !== aadhaarFlowRef.current) return;
      stopAadhaarPolling();
      closeAadhaarPopup();
      setAuthorizationUrl("");
      setSessionStatus("verified");
      setAadhaarErrorMessage("");
      await syncAadhaarVerifiedName(
        data?.verifiedName,
        data?.maskedIdentifier,
        () => flow === aadhaarFlowRef.current,
      );
      if (flow !== aadhaarFlowRef.current) return;
      setAadhaarVerified(true);
      setCompletedSteps((prev) => Array.from(new Set([...prev, 2])));
      toast.success("Aadhaar verification completed. Continue to PAN when ready.");
    },
    [stopAadhaarPolling, closeAadhaarPopup, syncAadhaarVerifiedName, setCompletedSteps],
  );

  const handleCheckAadhaarStatus = useCallback(
    async (quiet = false) => {
      if (
        !capabilities.aadhaar ||
        aadhaarRequestRef.current ||
        aadhaarStartRef.current ||
        aadhaarVerified ||
        sessionStatus === "verified"
      )
        return;
      if (quiet) {
        const decision = aadhaarPollingPolicy.check();
        if (decision === "timeout") {
          setAadhaarErrorMessage(
            "Automatic status checking has paused. Finish DigiLocker and click Check verification status to resume.",
          );
        }
        if (decision !== "ready") return;
      }
      const flow = aadhaarFlowRef.current;
      const request = {};
      aadhaarRequestRef.current = request;
      if (!quiet) setIsCheckingAadhaarStatus(true);
      try {
        const data = (await getAadhaarVerificationStatus(digilockerSessionId || undefined))?.data;
        if (flow !== aadhaarFlowRef.current) return;
        const status = String(data?.status || "").toUpperCase();
        if (!["VERIFIED", "FAILED", "EXPIRED", "PENDING", "PROCESSING"].includes(status)) {
          throw new Error("Unexpected verification status response");
        }
        if (aadhaarPollingPolicy.success(!quiet)) setAadhaarErrorMessage("");
        if (status === "VERIFIED") {
          await confirmAadhaar(data, flow);
        } else if (status === "FAILED" || status === "EXPIRED" || data?.stage === "expired") {
          stopAadhaarPolling();
          closeAadhaarPopup();
          setAuthorizationUrl("");
          setOtpSent(false);
          const expired = status === "EXPIRED" || data?.stage === "expired";
          setSessionStatus(expired ? "expired" : "failed");
          setAadhaarErrorMessage(
            expired
              ? "DigiLocker session expired. Restart verification."
              : "DigiLocker verification failed. Restart verification.",
          );
        } else if (["PENDING", "PROCESSING"].includes(status)) {
          setSessionStatus(status.toLowerCase());
          if (!quiet) toast.info("Verification is still in progress.");
        } else if (!quiet) {
          toast.info("Verification has not yet been confirmed. Please try again.");
        }
      } catch (error) {
        if (flow === aadhaarFlowRef.current) {
          const paused = aadhaarPollingPolicy.failure();
          setAadhaarErrorMessage(
            paused
              ? "Status checking is temporarily unavailable. Automatic checks are paused. Click Check verification status to retry."
              : "Unable to check verification status right now. PayTeam will retry shortly.",
          );
          if (!quiet)
            toast.error(parseApiError(error).message || "Failed to check Aadhaar status.");
        }
      } finally {
        if (aadhaarRequestRef.current === request) {
          aadhaarRequestRef.current = null;
          if (flow === aadhaarFlowRef.current) setIsCheckingAadhaarStatus(false);
        }
      }
    },
    [
      digilockerSessionId,
      capabilities.aadhaar,
      aadhaarVerified,
      sessionStatus,
      confirmAadhaar,
      stopAadhaarPolling,
      closeAadhaarPopup,
      aadhaarPollingPolicy,
    ],
  );

  useEffect(
    () => () => {
      aadhaarFlowRef.current += 1;
      aadhaarRequestRef.current = null;
      aadhaarStartRef.current = null;
      stopAadhaarPolling();
      closeAadhaarPopup();
    },
    [stopAadhaarPolling, closeAadhaarPopup],
  );

  // Poll only during Step 2, with a bounded retry policy. The server owns session expiry.
  useEffect(() => {
    if (
      !capabilities.aadhaar ||
      currentStep !== 2 ||
      !digilockerSessionId ||
      !["pending", "processing"].includes(sessionStatus)
    )
      return;
    const tick = () => {
      if (!document.hidden && navigator.onLine !== false) {
        void handleCheckAadhaarStatus(true);
      }
    };
    pollIntervalRef.current = setInterval(tick, 3500);
    const onVisible = () => {
      if (!document.hidden) tick();
    };
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", onVisible);
    tick();
    return () => {
      stopAadhaarPolling();
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [
    capabilities.aadhaar,
    currentStep,
    digilockerSessionId,
    sessionStatus,
    handleCheckAadhaarStatus,
    stopAadhaarPolling,
  ]);

  // Step 2: Open a real browser popup during the user's click, before awaiting IDTO.
  const handleTriggerOtp = async () => {
    if (
      !capabilities.aadhaar ||
      aadhaarStartRef.current ||
      aadhaarVerified ||
      sessionStatus === "verified"
    )
      return;
    const active =
      ["pending", "processing"].includes(sessionStatus) && Boolean(digilockerSessionId);
    if (active && (sessionStatus === "processing" || !authorizationUrl)) {
      await handleCheckAadhaarStatus();
      return;
    }
    // Reuse the same pending session; never initiate a second live provider request.
    if (active) {
      try {
        if (aadhaarPopupRef.current && !aadhaarPopupRef.current.closed) {
          aadhaarPopupRef.current.focus();
          setAadhaarErrorMessage("");
          return;
        }
      } catch {
        /* A detached cross-origin window can be reopened with the same URL. */
      }
    }
    let popup;
    try {
      const width = Math.min(580, window.screen.availWidth);
      const height = Math.min(760, window.screen.availHeight);
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
      popup = window.open(
        "about:blank",
        "_blank",
        `popup=yes,width=${width},height=${height},left=${left},top=${top}`,
      );
      if (!popup || popup.closed) throw new Error("Popup blocked");
      // Provider pages must not be able to navigate or script the PayTeam opener.
      popup.opener = null;
      popup.document.title = "Connecting to DigiLocker…";
      if (popup.document.body)
        popup.document.body.textContent = "Connecting securely to DigiLocker. Please wait…";
      aadhaarPopupRef.current = popup;
      try {
        popup.focus();
      } catch {
        /* Browser controls focus. */
      }
    } catch {
      try {
        popup?.close();
      } catch {
        /* No controllable window. */
      }
      setAadhaarErrorMessage("Allow pop-ups for PayTeam, then click verification again.");
      return;
    }
    setAadhaarErrorMessage("");
    if (active) {
      try {
        popup.location.replace(authorizationUrl);
      } catch {
        closeAadhaarPopup();
        setAadhaarErrorMessage("Could not open DigiLocker. Restart verification to try again.");
      }
      return;
    }
    const flow = ++aadhaarFlowRef.current;
    aadhaarPollingPolicy.reset();
    const request = {};
    aadhaarStartRef.current = request;
    aadhaarRequestRef.current = null;
    stopAadhaarPolling();
    setIsCheckingAadhaarStatus(false);
    setIsInitiatingDigilocker(true);
    setAuthorizationUrl("");
    setDigilockerSessionId(null);
    setOtpSent(false);
    setSessionStatus("idle");
    try {
      const res = await initiateAadhaarVerification(true, capabilities.consentVersion);
      if (flow !== aadhaarFlowRef.current) return;
      const url = new URL(res?.data?.authorizationUrl);
      if (
        url.protocol !== "https:" ||
        url.hostname !== "digilocker.idto.ai" ||
        url.username ||
        url.password ||
        url.port ||
        !res.data.sessionId
      ) {
        throw new Error("Unexpected DigiLocker authorization response");
      }
      setDigilockerSessionId(res.data.sessionId);
      setAuthorizationUrl(url.href);
      setOtpSent(true);
      setSessionStatus("pending");
      setAadhaarVerified(false);
      try {
        if (popup.closed) throw new Error("Popup closed");
        popup.location.replace(url.href);
      } catch {
        closeAadhaarPopup();
        setAadhaarErrorMessage(
          "The window closed before DigiLocker opened. Restart verification to reopen this session.",
        );
      }
    } catch (error) {
      if (flow !== aadhaarFlowRef.current) return;
      closeAadhaarPopup();
      setSessionStatus("failed");
      setAadhaarErrorMessage(
        parseApiError(error).message || "Unable to start Aadhaar verification.",
      );
      if (error?.response?.status === 409) {
        try {
          const status = (await getAadhaarVerificationStatus())?.data;
          if (flow !== aadhaarFlowRef.current) return;
          const state = String(status?.status || "").toUpperCase();
          if (state === "VERIFIED") {
            await confirmAadhaar(status, flow);
          } else if (status?.sessionId && ["PENDING", "PROCESSING"].includes(state)) {
            setDigilockerSessionId(status.sessionId);
            setOtpSent(true);
            setSessionStatus(state.toLowerCase());
            setAadhaarErrorMessage(
              "A session from an earlier page is active. Finish it in its existing window or wait for it to expire before restarting.",
            );
          }
        } catch {
          /* Preserve the original failure and allow retry. */
        }
      }
    } finally {
      if (aadhaarStartRef.current === request) {
        aadhaarStartRef.current = null;
        if (flow === aadhaarFlowRef.current) setIsInitiatingDigilocker(false);
      }
    }
  };

  const restoreVerifiedAadhaar = useCallback(
    async (data, isCurrent) => {
      if (!isCurrent()) return;
      setAadhaarVerified(true);
      setSessionStatus("verified");
      await syncAadhaarVerifiedName(data?.verifiedName, data?.maskedIdentifier, isCurrent, false);
    },
    [syncAadhaarVerifiedName],
  );

  return {
    authorizationUrl,
    otpSent,
    sessionStatus,
    aadhaarErrorMessage,
    isInitiatingDigilocker,
    isCheckingAadhaarStatus,
    aadhaarVerified,
    aadhaarVerifiedData,
    handleTriggerOtp,
    handleCheckAadhaarStatus,
    restoreVerifiedAadhaar,
  };
}
