import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { parseApiError } from "../../../utils/errorHandler";
import {
  getKycStatus,
  initiateAadhaarVerification,
  getAadhaarVerificationStatus,
} from "../kycApi.js";

// A redirect is not proof of verification. Only authenticated backend reads can confirm it.
export function useAadhaarVerification({
  consentVersion,
  setFormData,
  setCompletedSteps,
  updateUser,
}) {
  const requestRef = useRef(null);
  const [sessionStatus, setSessionStatus] = useState("idle");
  const [aadhaarErrorMessage, setAadhaarErrorMessage] = useState(() =>
    new URLSearchParams(window.location.search).get("aadhaar") === "failed"
      ? "DigiLocker verification could not be completed. Check the status or restart verification."
      : "",
  );
  const [isInitiatingDigilocker, setIsInitiatingDigilocker] = useState(false);
  const [isCheckingAadhaarStatus, setIsCheckingAadhaarStatus] = useState(false);
  const [aadhaarVerified, setAadhaarVerified] = useState(false);
  const [aadhaarVerifiedData, setAadhaarVerifiedData] = useState({});

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("aadhaar")) {
      url.searchParams.delete("aadhaar");
      window.history.replaceState(window.history.state, "", url.href);
    }
    return () => {
      requestRef.current = null;
    };
  }, []);

  // Synchronize real legal name fetched from UIDAI Aadhaar across entire app state
  const syncAadhaarVerifiedName = useCallback(
    async (
      directVerifiedName,
      maskedId,
      isCurrent = () => true,
      allowLookup = true,
    ) => {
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
            verifiedMaskedId =
              verifiedMaskedId || kycData.aadhaar?.maskedIdentifier;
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

  const restoreVerifiedAadhaar = useCallback(
    async (data, isCurrent) => {
      if (!isCurrent()) return;
      setAadhaarVerified(true);
      setSessionStatus("verified");
      setAadhaarErrorMessage("");
      await syncAadhaarVerifiedName(
        data?.verifiedName,
        data?.maskedIdentifier,
        isCurrent,
        false,
      );
    },
    [syncAadhaarVerifiedName],
  );

  // A manual read is also used to recover an existing session after HTTP 409.
  const readStatus = useCallback(
    async (isCurrent) => {
      const data = (await getAadhaarVerificationStatus())?.data;
      if (!isCurrent()) return;
      const status = String(data?.status || "").toUpperCase();
      if (status === "VERIFIED") {
        await syncAadhaarVerifiedName(
          data?.verifiedName,
          data?.maskedIdentifier,
          isCurrent,
        );
        if (!isCurrent()) return;
        setAadhaarVerified(true);
        setSessionStatus("verified");
        setAadhaarErrorMessage("");
        setCompletedSteps((prev) => Array.from(new Set([...prev, 2])));
        toast.success(
          "Aadhaar verification completed. Continue to PAN when ready.",
        );
      } else if (
        status === "EXPIRED" ||
        status === "FAILED" ||
        data?.stage === "expired"
      ) {
        const expired = status === "EXPIRED" || data?.stage === "expired";
        setSessionStatus(expired ? "expired" : "failed");
        setAadhaarErrorMessage(
          expired
            ? "DigiLocker session expired. Restart verification."
            : "DigiLocker verification failed. Restart verification.",
        );
      } else if (status === "PENDING" || status === "PROCESSING") {
        setSessionStatus(status.toLowerCase());
        setAadhaarErrorMessage("");
        toast.info(
          "Verification is still in progress. Check again after completing DigiLocker.",
        );
      } else {
        throw new Error("Unexpected verification status response");
      }
    },
    [syncAadhaarVerifiedName, setCompletedSteps],
  );

  const handleCheckAadhaarStatus = useCallback(async () => {
    if (requestRef.current || aadhaarVerified) return;
    const request = {};
    requestRef.current = request;
    const isCurrent = () => requestRef.current === request;
    setIsCheckingAadhaarStatus(true);
    try {
      await readStatus(isCurrent);
    } catch (error) {
      if (!isCurrent()) return;
      if (error?.response?.status === 404) setSessionStatus("idle");
      setAadhaarErrorMessage(
        parseApiError(error).message || "Unable to check verification status.",
      );
    } finally {
      if (isCurrent()) {
        requestRef.current = null;
        setIsCheckingAadhaarStatus(false);
      }
    }
  }, [aadhaarVerified, readStatus]);

  const startAadhaarVerification = async () => {
    if (
      !consentVersion ||
      requestRef.current ||
      aadhaarVerified ||
      ["pending", "processing"].includes(sessionStatus)
    )
      return;
    const request = {};
    requestRef.current = request;
    const isCurrent = () => requestRef.current === request;
    setIsInitiatingDigilocker(true);
    setAadhaarErrorMessage("");
    try {
      const response = await initiateAadhaarVerification(true, consentVersion);
      if (!isCurrent()) return;
      const url = new URL(response?.data?.authorizationUrl);
      const live =
        url.protocol === "https:" &&
        url.hostname === "digilocker.idto.ai" &&
        !url.port;
      const mock =
        import.meta.env.DEV &&
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
        url.pathname === "/api/kyc/digilocker/mock-authorize";
      if (
        (!live && !mock) ||
        url.username ||
        url.password ||
        !response?.data?.sessionId
      ) {
        throw new Error("Unexpected DigiLocker authorization response");
      }
      window.location.assign(url.href);
      setSessionStatus("pending");
    } catch (error) {
      if (!isCurrent()) return;
      setSessionStatus("failed");
      setAadhaarErrorMessage(
        parseApiError(error).message || "Unable to start Aadhaar verification.",
      );
      if (error?.response?.status === 409) {
        try {
          await readStatus(isCurrent);
        } catch {
          // Preserve the original initiation error and allow a manual status check.
        }
      }
    } finally {
      if (isCurrent()) {
        requestRef.current = null;
        setIsInitiatingDigilocker(false);
      }
    }
  };

  return {
    sessionStatus,
    aadhaarErrorMessage,
    isInitiatingDigilocker,
    isCheckingAadhaarStatus,
    aadhaarVerified,
    aadhaarVerifiedData,
    startAadhaarVerification,
    handleCheckAadhaarStatus,
    restoreVerifiedAadhaar,
  };
}
