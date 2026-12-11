import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  lazy,
  Suspense,
} from "react";
import { useNavigate } from "react-router-dom";
import {
  User,
  CreditCard,
  Building2,
  Camera,
  Send,
  ChevronRight,
  RefreshCw,
  Smartphone,
  FileSignature,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { parseApiError } from "../../utils/errorHandler";
import { isAdminRole } from "../../constants/roles";
import { useAuth } from "../../context/AuthContext";
import { getCurrentUser } from "../../api/auth.api";
import { useKycCapabilities } from "./hooks/useKycCapabilities";

// Reusable White-Theme Components
import KycStepper from "./components/KycStepper";
import Step1BasicDetails from "./components/Step1BasicDetails";
import Step2AadhaarAuth from "./components/Step2AadhaarAuth";
import Step1OtpVerification from "./components/Step1OtpVerification";
import Step3PanVerification from "./components/Step3PanVerification";
import Step4BankDetails from "./components/Step4BankDetails";
import Step7ReviewSubmit from "./components/Step7ReviewSubmit";
import KycSuccessView from "./components/KycSuccessView";
import KycRejectedView from "./components/KycRejectedView";
import { interpretKycStatus, currentMediaState } from "./utils/kycFlow";
import { createAadhaarPollingPolicy } from "./utils/aadhaarPolling";

// KYC Backend API Services
import {
  getKycStatus,
  getSubmissionStatus,
  restartRejectedKyc,
  getMediaUploadStatus,
  saveBasicDetails,
  requestBasicDetailsOtp,
  verifyBasicDetailsOtp,
  initiateAadhaarVerification,
  getAadhaarVerificationStatus,
  verifyPanDetails,
  verifyBankDetails,
  confirmBankDetails,
  getBankDetails,
  uploadKycMedia,
  acceptAgreement,
  submitKycApplication,
} from "./kycApi";

// Defer the media and agreement forms until their server-confirmed step is opened.
const Step5MediaUploads = lazy(() => import("./components/Step5MediaUploads"));
const Step6Agreements = lazy(() => import("./components/Step6Agreements"));

function KycStepLoading() {
  return (
    <div
      role="status"
      className="min-h-[380px] space-y-4 rounded-xl p-4 text-sm text-slate-600"
    >
      <p>Loading verification step…</p>
      <div aria-hidden="true" className="space-y-4">
        <div className="h-5 w-2/5 rounded bg-slate-200" />
        <div className="h-32 rounded-xl bg-slate-100" />
        <div className="h-20 rounded-xl bg-slate-100" />
        <div className="h-10 w-32 rounded-xl bg-slate-200" />
      </div>
    </div>
  );
}

export function KycVerificationPage() {
  const navigate = useNavigate();
  const {
    capabilities,
    capabilitiesState,
    capabilitiesError,
    retryCapabilities,
  } = useKycCapabilities();
  const [authorizationUrl, setAuthorizationUrl] = useState("");
  const pollIntervalRef = useRef(null);
  const aadhaarPopupRef = useRef(null);
  const aadhaarRequestRef = useRef(null);
  const aadhaarStartRef = useRef(null);
  const aadhaarFlowRef = useRef(0);
  const aadhaarPollingPolicy = useRef(null);
  if (!aadhaarPollingPolicy.current)
    aadhaarPollingPolicy.current = createAadhaarPollingPolicy();

  const closeAadhaarPopup = useCallback(() => {
    const popup = aadhaarPopupRef.current;
    aadhaarPopupRef.current = null;
    try {
      if (popup && !popup.closed) popup.close();
    } catch {
      /* Cross-origin window may be detached. */
    }
  }, []);

  const { user: storedUser, updateUser, logout } = useAuth();

  const [currentStep, setCurrentStep] = useState(1);
  const [completedSteps, setCompletedSteps] = useState([]);
  const [kycStatus, setKycStatus] = useState(null);
  const [rejectionReason, setRejectionReason] = useState(null);
  const [isLoadingKycStatus, setIsLoadingKycStatus] = useState(true);
  const [kycStatusError, setKycStatusError] = useState("");
  const [isRestarting, setIsRestarting] = useState(false);
  const [refreshStatusKey, setRefreshStatusKey] = useState(0);
  const restartFlagKey = storedUser?.id
    ? `aquapay_kyc_restarted_${storedUser.id}`
    : null;
  const [isRestartFlow, setIsRestartFlow] = useState(() => {
    try {
      return Boolean(
        restartFlagKey && localStorage.getItem(restartFlagKey) === "true",
      );
    } catch {
      return false;
    }
  });
  const [step1Errors, setStep1Errors] = useState({});
  const [isSavingStep, setIsSavingStep] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [referenceId, setReferenceId] = useState(storedUser?.kyc?.caseId || "");

  // Step 1 OTP sub-phase states
  const [step1OtpPhase, setStep1OtpPhase] = useState(false);
  const [step1OtpMode, setStep1OtpMode] = useState(null);
  const [step1OtpValue, setStep1OtpValue] = useState(["", "", "", "", "", ""]);
  const [step1OtpTimer, setStep1OtpTimer] = useState(0);
  const [isRequestingStep1Otp, setIsRequestingStep1Otp] = useState(false);
  const [isVerifyingStep1Otp, setIsVerifyingStep1Otp] = useState(false);
  const [step1OtpError, setStep1OtpError] = useState("");

  // Step 2 (Aadhaar / DigiLocker) states
  const [digilockerSessionId, setDigilockerSessionId] = useState(null);
  const [otpSent, setOtpSent] = useState(false);
  const [sessionStatus, setSessionStatus] = useState("idle"); // "idle" | "pending" | "processing" | "verified" | "failed" | "expired"
  const [aadhaarErrorMessage, setAadhaarErrorMessage] = useState("");
  const [isInitiatingDigilocker, setIsInitiatingDigilocker] = useState(false);
  const [isCheckingAadhaarStatus, setIsCheckingAadhaarStatus] = useState(false);
  const [aadhaarVerified, setAadhaarVerified] = useState(false);
  const [aadhaarVerifiedData, setAadhaarVerifiedData] = useState({});

  // Step 3 (PAN) states
  const [panVerified, setPanVerified] = useState(false);
  const [panLoading, setPanLoading] = useState(false);
  const [panError, setPanError] = useState("");
  const [bankPreview, setBankPreview] = useState(null);
  const [bankError, setBankError] = useState("");
  const bankRequestRef = useRef(false);

  // Step 5 (Media Uploads) granular tracking
  const mediaRequestRef = useRef(false);
  const [uploadStates, setUploadStates] = useState({
    selfie: { status: "idle", name: "", error: null },
    video: { status: "idle", name: "", error: null },
    shop: { status: "idle", name: "", error: null },
  });

  const [formData, setFormData] = useState({
    fullName: storedUser?.name || "",
    phone: storedUser?.mobile?.replace(/^\+91/, "") || "",
    email: storedUser?.email || "",
    panNumber: "",
    panHolderName: "",
    panDob: "",
    businessType: "Sole Proprietorship",
    shopAddress: storedUser?.address || "",
    address: storedUser?.address || "",

    accountNumber: "",
    confirmAccountNumber: "",
    ifscCode: "",
    bankName: "",

    selfieFile: null,
    videoFile: null,
    shopPhotoFile: null,

    agreedTerms: false,
    agreedDataProcessing: false,
    agreedCreditCheck: false,
  });

  const steps = [
    { id: 1, name: "Basic Details", icon: User, desc: "Personal & Business" },
    { id: 2, name: "Aadhaar Auth", icon: Smartphone, desc: "UIDAI OTP verify" },
    {
      id: 3,
      name: "PAN Verification",
      icon: CreditCard,
      desc: "Income Tax ID",
    },
    {
      id: 4,
      name: "Bank Details",
      icon: Building2,
      desc: "Settlement account",
    },
    { id: 5, name: "Media Uploads", icon: Camera, desc: "Photos & Video" },
    { id: 6, name: "Agreements", icon: FileSignature, desc: "Terms & consent" },
    { id: 7, name: "Review & Submit", icon: Send, desc: "Final submission" },
  ];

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

      if (allowLookup && !finalName) {
        try {
          const meRes = await getCurrentUser();
          finalName = meRes?.data?.name || null;
        } catch {
          // Profile name is informational and not an Aadhaar verification source.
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
    [updateUser],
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
      toast.success(
        "Aadhaar verification completed. Continue to PAN when ready.",
      );
    },
    [stopAadhaarPolling, closeAadhaarPopup, syncAadhaarVerifiedName],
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
        const decision = aadhaarPollingPolicy.current.check();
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
        const data = (
          await getAadhaarVerificationStatus(digilockerSessionId || undefined)
        )?.data;
        if (flow !== aadhaarFlowRef.current) return;
        const status = String(data?.status || "").toUpperCase();
        if (
          !["VERIFIED", "FAILED", "EXPIRED", "PENDING", "PROCESSING"].includes(
            status,
          )
        ) {
          throw new Error("Unexpected verification status response");
        }
        if (aadhaarPollingPolicy.current.success(!quiet))
          setAadhaarErrorMessage("");
        if (status === "VERIFIED") {
          await confirmAadhaar(data, flow);
        } else if (
          status === "FAILED" ||
          status === "EXPIRED" ||
          data?.stage === "expired"
        ) {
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
          toast.info(
            "Verification has not yet been confirmed. Please try again.",
          );
        }
      } catch (error) {
        if (flow === aadhaarFlowRef.current) {
          const paused = aadhaarPollingPolicy.current.failure();
          setAadhaarErrorMessage(
            paused
              ? "Status checking is temporarily unavailable. Automatic checks are paused. Click Check verification status to retry."
              : "Unable to check verification status right now. PayTeam will retry shortly.",
          );
          if (!quiet)
            toast.error(
              parseApiError(error).message || "Failed to check Aadhaar status.",
            );
        }
      } finally {
        if (aadhaarRequestRef.current === request) {
          aadhaarRequestRef.current = null;
          if (flow === aadhaarFlowRef.current)
            setIsCheckingAadhaarStatus(false);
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
      void handleCheckAadhaarStatus(true);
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

  // Check authoritative KYC case + submission status on load and on explicit refresh.
  // Fail closed on conflicting backend responses rather than showing an editable Step 1.
  useEffect(() => {
    if (storedUser && isAdminRole(storedUser)) {
      navigate("/admin/dashboard", { replace: true });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    async function fetchStatus() {
      setIsLoadingKycStatus(true);
      setKycStatusError("");
      try {
        const response = await getKycStatus(signal, {
          includeSubmission: true,
        });
        if (signal.aborted) return;
        const state = interpretKycStatus(response?.data);
        setKycStatus(state.status);
        setCompletedSteps(state.completedSteps);
        setCurrentStep(state.currentStep || 1);

        if (response?.data?.hasCase === false) {
          setIsSubmitted(false);
          setRejectionReason(null);
          setIsRestartFlow(false);
          return;
        }

        // New servers include the submission projection from the same case/step
        // read. Only older servers lacking the field need the legacy request.
        // Keep the status consistency check and conditional media/bank reads.
        const submissionRead = Object.hasOwn(response.data, "submission")
          ? Promise.resolve({ data: response.data.submission })
          : getSubmissionStatus(signal);
        const loadMedia =
          state.view === "wizard" && state.completedSteps.includes(4);
        const [submissionResponse, media, bank] = await Promise.all([
          submissionRead,
          loadMedia
            ? getMediaUploadStatus(signal)
                .then((res) => {
                  if (
                    !res?.data ||
                    String(res.data.status).toLowerCase() !== state.status
                  ) {
                    throw new Error(
                      "Media status changed. Refresh to continue safely.",
                    );
                  }
                  return res.data;
                })
                .catch((error) => {
                  if (error?.response?.status === 404) return null;
                  throw error;
                })
            : Promise.resolve(null),
          loadMedia
            ? getBankDetails(signal)
                .then((res) => res?.data || null)
                .catch(() => null)
            : Promise.resolve(null),
        ]);
        const submission = submissionResponse?.data;
        if (signal.aborted) return;
        if (
          !submission ||
          String(submission.status).toLowerCase() !== state.status
        ) {
          throw new Error(
            "KYC review status changed while loading. Refresh to get the latest result.",
          );
        }
        setRejectionReason(
          state.status === "rejected"
            ? submission.rejectionReason || null
            : null,
        );

        if (state.view === "approved") {
          if (restartFlagKey) localStorage.removeItem(restartFlagKey);
          navigate("/user/dashboard", { replace: true });
          return;
        }
        if (state.view === "submitted") {
          if (restartFlagKey) localStorage.removeItem(restartFlagKey);
          setIsSubmitted(true);
          setIsRestartFlow(false);
          setReferenceId(
            submission.caseId
              ? `AQP-${String(submission.caseId).padStart(6, "0")}`
              : "",
          );
          return;
        }
        setIsSubmitted(false);
        if (state.view === "rejected") {
          if (restartFlagKey) localStorage.removeItem(restartFlagKey);
          setIsRestartFlow(false);
          setUploadStates(currentMediaState());
          setFormData((prev) => ({
            ...prev,
            selfieFile: null,
            videoFile: null,
            shopPhotoFile: null,
            agreedTerms: false,
            currentAgreementAccepted: false,
            mediaConsent: false,
            agreedDataProcessing: false,
            agreedCreditCheck: false,
          }));
          return;
        }

        const restarted = media
          ? Boolean(media.isRestartAttempt && state.status === "pending")
          : Boolean(
              loadMedia &&
              restartFlagKey &&
              localStorage.getItem(restartFlagKey) === "true" &&
              state.status === "pending",
            );

        setIsRestartFlow(restarted);

        if (restartFlagKey && media) {
          if (restarted) {
            localStorage.setItem(restartFlagKey, "true");
          } else {
            localStorage.removeItem(restartFlagKey);
          }
        }

        setUploadStates(
          currentMediaState(
            media?.uploadedTypes || [],
            state.completedSteps.includes(5),
          ),
        );

        setFormData((prev) => ({
          ...prev,
          // Old acceptance rows do not make a reset Step 6 complete.
          agreedTerms: state.completedSteps.includes(6),
        }));
        if (state.completedSteps.includes(2)) {
          setAadhaarVerified(true);
          setSessionStatus("verified");
          // Name sync is informational; verified steps remain the source of truth.
          // Restore masked Aadhaar from the authenticated KYC status response.
          // Never invent the last four digits or read them from localStorage.
          await syncAadhaarVerifiedName(
            response?.data?.aadhaar?.verifiedName,
            response?.data?.aadhaar?.maskedIdentifier,
            () => !signal.aborted,
            false, // Status response already contains the authoritative display fields.
          );
          if (signal.aborted) return;
        }
        if (state.completedSteps.includes(3)) {
          setPanVerified(true);
          // Rehydrate only verified PAN display data from this merchant's
          // authenticated KYC status. The PAN verification API is unchanged.
          const verifiedPan = response?.data?.pan;
          const mask = verifiedPan?.maskedIdentifier;
          const validMask =
            typeof mask === "string" && /^X{6}[0-9]{3}[A-Z]$/.test(mask);

          setFormData((prev) => ({
            ...prev,
            panMasked: validMask ? mask : "",
            ...(verifiedPan?.verifiedName
              ? { panName: verifiedPan.verifiedName }
              : {}),
          }));
        }
        if (
          state.completedSteps.includes(4) &&
          bank?.verificationStatus === "verified"
        ) {
          setFormData((prev) => ({
            ...prev,
            accountHolderName: bank.accountHolderName || "",
            bankName: bank.bankName || prev.bankName,
            ifscCode: bank.ifscCode || prev.ifscCode,
            accountNumber: `••••••••${bank.accountNumberLast4 || "XXXX"}`,
            confirmAccountNumber: `••••••••${bank.accountNumberLast4 || "XXXX"}`,
          }));
        }
      } catch (error) {
        if (!signal.aborted) {
          setKycStatusError(
            error?.message ||
              parseApiError(error).message ||
              "Unable to load KYC status.",
          );
        }
      } finally {
        if (!signal.aborted) setIsLoadingKycStatus(false);
      }
    }
    fetchStatus();
    return () => controller.abort();
  }, [navigate, syncAadhaarVerifiedName, refreshStatusKey]);

  const handleRefreshStatus = () => setRefreshStatusKey((value) => value + 1);

  const handleRestartRejectedKyc = async () => {
    if (isRestarting) return;
    setIsRestarting(true);
    try {
      const response = await restartRejectedKyc();
      if (
        response?.data?.status !== "pending" ||
        Number(response?.data?.currentStep) !== 5
      ) {
        throw new Error(
          "The server did not confirm a restart at Step 5. Refresh KYC status before continuing.",
        );
      }

      setKycStatus("pending");
      setIsSubmitted(false);
      setRejectionReason(null);
      setCurrentStep(5);
      setCompletedSteps([1, 2, 3, 4]);
      setUploadStates({
        selfie: { status: "idle", name: "", error: null },
        video: { status: "idle", name: "", error: null },
        shop: { status: "idle", name: "", error: null },
      });
      setFormData((prev) => ({
        ...prev,
        selfieFile: null,
        videoFile: null,
        shopPhotoFile: null,
        agreedTerms: false,
        currentAgreementAccepted: false,
        mediaConsent: false,
        agreedDataProcessing: false,
        agreedCreditCheck: false,
      }));
      setIsRestartFlow(true);
      if (restartFlagKey) localStorage.setItem(restartFlagKey, "true");
      updateUser({
        kyc: { ...storedUser?.kyc, status: "pending", currentStep: 5 },
      });
      toast.success("KYC reopened. Please upload all three fresh media files.");
      window.scrollTo({ top: 0, behavior: "smooth" });
      handleRefreshStatus();
    } catch (err) {
      toast.error(parseApiError(err).message || "Could not restart KYC.");
      // A network error can happen after the server commits a restart. Recheck
      // status so the merchant can continue instead of attempting it twice.
      handleRefreshStatus();
    } finally {
      setIsRestarting(false);
    }
  };

  // Step 1 OTP countdown
  useEffect(() => {
    let interval = null;
    if (step1OtpPhase && step1OtpTimer > 0) {
      interval = setInterval(() => setStep1OtpTimer((t) => t - 1), 1000);
    }
    return () => clearInterval(interval);
  }, [step1OtpPhase, step1OtpTimer]);

  // Step 1: Request OTP
  const handleRequestStep1Otp = async () => {
    setIsRequestingStep1Otp(true);
    setStep1OtpError("");
    try {
      const response = await requestBasicDetailsOtp();
      setStep1OtpMode(response.data?.deliveryMode ?? null);
      setStep1OtpTimer(60);
      setStep1OtpValue(["", "", "", "", "", ""]);
      toast.info(response.message || "Verification code requested.");
    } catch (err) {
      const parsed = parseApiError(err);
      if (parsed.type === "RATE_LIMIT") {
        setStep1OtpError("Please wait before requesting another OTP.");
        toast.error("Please wait before requesting another OTP.");
      } else {
        toast.error(
          parsed.message || "Failed to request OTP. Please try again.",
        );
      }
    } finally {
      setIsRequestingStep1Otp(false);
    }
  };

  // Step 1: Verify OTP
  const handleVerifyStep1Otp = async () => {
    const otp = step1OtpValue.join("");
    if (otp.length !== 6) {
      setStep1OtpError("Please enter all 6 digits of the OTP.");
      return;
    }
    setStep1OtpError("");
    setIsVerifyingStep1Otp(true);
    try {
      await verifyBasicDetailsOtp(otp);
      setCompletedSteps((prev) => Array.from(new Set([...prev, 1])));
      setStep1OtpPhase(false);
      toast.success(
        "Step 1 verified successfully! Proceeding to Aadhaar verification.",
      );
      setCurrentStep(2);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      const parsed = parseApiError(err);
      setStep1OtpError(
        parsed.message || "Invalid or expired OTP. Please try again.",
      );
      toast.error(
        parsed.message || "Invalid or expired OTP. Please try again.",
      );
    } finally {
      setIsVerifyingStep1Otp(false);
    }
  };

  const handleChange = (field, value) => {
    if (
      [
        "accountNumber",
        "confirmAccountNumber",
        "ifscCode",
        "bankConsent",
      ].includes(field)
    ) {
      setBankPreview(null);
      setBankError("");
    }
    setFormData((prev) => ({ ...prev, [field]: value }));

    if (step1Errors[field]) {
      setStep1Errors((prev) => {
        const updated = { ...prev };
        delete updated[field];
        return updated;
      });
    }
  };

  // Strict Validation for Step 1
  const validateStep1 = () => {
    const errors = {};

    if (!formData.fullName || formData.fullName.trim().length < 2) {
      errors.fullName = "Full Legal Name is required (minimum 2 characters).";
    }

    const cleanPhone = String(formData.phone || "").replace(/\D/g, "");
    if (!cleanPhone || cleanPhone.length !== 10) {
      errors.phone = "Please enter a valid 10-digit mobile number.";
    }

    const emailTrimmed = String(formData.email || "").trim();
    if (!emailTrimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      errors.email = "Please enter a valid email address.";
    }

    const shopAddr = (formData.shopAddress || formData.address || "").trim();
    if (!shopAddr || shopAddr.length < 3) {
      errors.shopAddress = "Operating Commercial Address is required.";
    }

    setStep1Errors(errors);
    return Object.keys(errors).length === 0;
  };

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
      ["pending", "processing"].includes(sessionStatus) &&
      Boolean(digilockerSessionId);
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
      const left = Math.max(
        0,
        Math.round(window.screenX + (window.outerWidth - width) / 2),
      );
      const top = Math.max(
        0,
        Math.round(window.screenY + (window.outerHeight - height) / 2),
      );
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
        popup.document.body.textContent =
          "Connecting securely to DigiLocker. Please wait…";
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
      setAadhaarErrorMessage(
        "Allow pop-ups for PayTeam, then click verification again.",
      );
      return;
    }
    setAadhaarErrorMessage("");
    if (active) {
      try {
        popup.location.replace(authorizationUrl);
      } catch {
        closeAadhaarPopup();
        setAadhaarErrorMessage(
          "Could not open DigiLocker. Restart verification to try again.",
        );
      }
      return;
    }
    const flow = ++aadhaarFlowRef.current;
    aadhaarPollingPolicy.current.reset();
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
      const res = await initiateAadhaarVerification(
        true,
        capabilities.consentVersion,
      );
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
          } else if (
            status?.sessionId &&
            ["PENDING", "PROCESSING"].includes(state)
          ) {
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

  // Step 3: PAN Verification
  const handleVerifyPan = async () => {
    if (!capabilities.pan || panLoading) return;
    const panNumber = String(formData.panNumber || "")
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(panNumber)) return;
    setPanLoading(true);
    setPanError("");
    try {
      const panHolderName = String(formData.panHolderName || "")
        .trim()
        .replace(/\s+/g, " ");
      const panDob = String(formData.panDob || "").trim();
      if (!panHolderName || !panDob) {
        setPanError(
          "Enter the name and date of birth exactly as registered on PAN.",
        );
        return;
      }
      const { data } = await verifyPanDetails({
        panNumber,
        name: panHolderName,
        dob: panDob,
        consent: true,
        consentVersion: capabilities.consentVersion,
      });
      if (data?.status !== "verified" || data.developmentOnly === true)
        throw new Error("Real PAN verification was not confirmed");
      const status = await getKycStatus();
      if (!status?.data?.completedSteps?.includes(3))
        throw new Error("PAN completion was not confirmed by the backend");
      setPanVerified(true);
      setCompletedSteps((prev) => Array.from(new Set([...prev, 3])));
      setFormData((prev) => ({
        ...prev,
        panNumber: "",
        panHolderName: "",
        panDob: "",
        panMasked: data.maskedIdentifier || "",
        panName: data.verifiedName || "",
      }));
      toast.success("PAN verification confirmed.");
    } catch (error) {
      setPanError(parseApiError(error).message || "PAN verification failed.");
    } finally {
      setPanLoading(false);
    }
  };

  // Step 4: verify without saving; keep the customer on this step.
  const handleVerifyBank = async () => {
    if (
      !capabilities.bank ||
      !formData.bankConsent ||
      bankRequestRef.current ||
      completedSteps.includes(4)
    )
      return;
    const accountNumber = String(formData.accountNumber || "");
    const ifscCode = String(formData.ifscCode || "")
      .trim()
      .toUpperCase();
    if (
      !/^\d{9,18}$/.test(accountNumber) ||
      accountNumber !== formData.confirmAccountNumber ||
      !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode)
    ) {
      setBankError("Enter matching account numbers and a valid IFSC code.");
      return;
    }
    bankRequestRef.current = true;
    setIsSavingStep(true);
    setBankPreview(null);
    setBankError("");
    try {
      const { data } = await verifyBankDetails(
        { accountNumber, ifscCode },
        capabilities.consentVersion,
      );
      if (
        data?.verificationStatus !== "verified" ||
        !data.previewToken ||
        !data.accountHolderName ||
        !data.bankName ||
        data.ifscCode !== ifscCode ||
        data.accountNumberLast4 !== accountNumber.slice(-4)
      ) {
        throw new Error("Bank verification was not confirmed");
      }
      setBankPreview(data);
      toast.success(
        "Bank account verified. Review the details before continuing.",
      );
    } catch (error) {
      setBankError(
        parseApiError(error).message ||
          "Bank verification failed. Check your details and try again.",
      );
    } finally {
      bankRequestRef.current = false;
      setIsSavingStep(false);
    }
  };

  // Step 5: Granular Media Upload
  const handleFileUpload = async (file, assetType, fieldName) => {
    if (
      !capabilities.media ||
      !formData.mediaConsent ||
      mediaRequestRef.current
    )
      return;
    const stateKey = {
      selfie: "selfie",
      consent_video: "video",
      shop_image: "shop",
    }[assetType];
    if (!stateKey || uploadStates[stateKey]?.status === "uploaded") return;
    mediaRequestRef.current = true;

    const markUploaded = (recovered = false) => {
      setUploadStates((prev) => ({
        ...prev,
        [stateKey]: {
          status: "uploaded",
          name: recovered ? "Confirmed by server" : file.name,
          error: null,
        },
      }));
      // A recovered asset may belong to an earlier successful attempt, not this local file.
      setFormData((prev) => ({
        ...prev,
        [fieldName]: recovered ? null : file,
      }));
      toast.success(
        recovered
          ? "Media upload confirmed by server."
          : `${file.name} uploaded successfully.`,
      );
    };
    const serverHasAsset = async () => {
      const response = await getMediaUploadStatus();
      const data = response?.data;
      if (data?.status !== "pending" || !Array.isArray(data.uploadedTypes)) {
        throw new Error(
          "Media status could not be confirmed. Refresh your KYC status before retrying.",
        );
      }
      return data.uploadedTypes.includes(assetType);
    };

    setUploadStates((prev) => ({
      ...prev,
      [stateKey]: { status: "uploading", name: file.name, error: null },
    }));
    let postAttempted = false;
    try {
      // Never resend a failed upload before checking whether the server saved it.
      if (uploadStates[stateKey]?.status === "failed") {
        try {
          if (await serverHasAsset()) {
            markUploaded(true);
            return;
          }
        } catch {
          throw new Error(
            "Unable to check the previous upload. Please retry the status check before uploading again.",
          );
        }
      }
      postAttempted = true;
      await uploadKycMedia(file, assetType, capabilities.consentVersion);
      markUploaded();
    } catch (err) {
      const status = err?.response?.status;
      // A timeout, network failure, conflict or 5xx may arrive after a successful commit.
      if (
        postAttempted &&
        (!status || status === 408 || status === 409 || status >= 500)
      ) {
        try {
          if (await serverHasAsset()) {
            markUploaded(true);
            return;
          }
        } catch {
          /* Keep the failure; do not infer success from an unreachable server. */
        }
      }
      const parsed = parseApiError(err);
      const errMsg =
        !status &&
        err?.message?.startsWith("Unable to check the previous upload")
          ? err.message
          : parsed.message || `Failed to upload ${file.name}.`;
      setUploadStates((prev) => ({
        ...prev,
        [stateKey]: { status: "failed", name: file.name, error: errMsg },
      }));
      toast.error(errMsg);
    } finally {
      mediaRequestRef.current = false;
    }
  };

  // Step navigation with validation
  const handleNextStep = async () => {
    // STEP 1 VALIDATION
    if (currentStep === 1) {
      if (completedSteps.includes(1)) {
        setCurrentStep(2);
        return;
      }
      const isValid = validateStep1();
      if (!isValid) {
        toast.error(
          "Please fill in all required fields accurately before proceeding.",
        );
        return;
      }

      setIsSavingStep(true);
      try {
        await saveBasicDetails({
          businessType: formData.businessType,
          shopAddress: formData.shopAddress || formData.address,
        });

        toast.success("Basic details saved.");
        setStep1OtpPhase(true);
        setStep1OtpMode(null);
        setStep1OtpTimer(0);
        setStep1OtpValue(["", "", "", "", "", ""]);
        setStep1OtpError("");
        window.scrollTo({ top: 0, behavior: "smooth" });

        try {
          const response = await requestBasicDetailsOtp();
          setStep1OtpMode(response.data?.deliveryMode ?? null);
          setStep1OtpTimer(60);
          toast.info(response.message || "Verification code requested.");
        } catch (otpErr) {
          const parsedOtp = parseApiError(otpErr);
          if (parsedOtp.type !== "RATE_LIMIT") {
            toast.error(parsedOtp.message || "Failed to auto-request OTP.");
          }
        }
      } catch (err) {
        const parsed = parseApiError(err);
        if (parsed.fieldErrors && Object.keys(parsed.fieldErrors).length > 0) {
          setStep1Errors((prev) => ({ ...prev, ...parsed.fieldErrors }));
        }
        toast.error(
          parsed.message ||
            "Failed to save Basic Details. Please verify your data.",
        );
      } finally {
        setIsSavingStep(false);
      }
      return;
    }

    // STEP 2 VALIDATION (Aadhaar)
    if (currentStep === 2) {
      if (!capabilities.aadhaar && !completedSteps.includes(2)) return;
      if (!aadhaarVerified) {
        if (otpSent) {
          toast.error(
            "Complete DigiLocker authorization and check verification status.",
          );
        } else {
          toast.error(
            "Complete Aadhaar verification before proceeding to Step 3.",
          );
        }
        return;
      }
      setCompletedSteps((prev) => Array.from(new Set([...prev, 2])));
      toast.success("Step 2 completed. Proceeding to PAN.");
      setCurrentStep(3);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    // STEP 3 VALIDATION (PAN)
    if (currentStep === 3) {
      if (completedSteps.includes(3)) {
        setCurrentStep(4);
        return;
      }
      toast.error("Complete PAN verification before proceeding.");
      return;
    }

    // STEP 4: confirmation is deliberately separate from the provider lookup.
    if (currentStep === 4) {
      if (completedSteps.includes(4)) {
        setCurrentStep(5);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      if (
        !capabilities.bank ||
        !formData.bankConsent ||
        !bankPreview?.previewToken ||
        bankRequestRef.current
      )
        return;
      bankRequestRef.current = true;
      setIsSavingStep(true);
      setBankError("");
      try {
        const { data } = await confirmBankDetails(
          bankPreview.previewToken,
          capabilities.consentVersion,
        );
        if (data?.verificationStatus !== "verified" || data.stepNumber !== 4)
          throw new Error("Bank confirmation was not received");
        setFormData((prev) => ({
          ...prev,
          accountHolderName: data.accountHolderName || "",
          bankName: data.bankName || "",
          accountNumber: `••••••••${data.accountNumberLast4 || ""}`,
          confirmAccountNumber: "",
          ifscCode: data.ifscCode || "",
        }));
        setCompletedSteps((prev) => Array.from(new Set([...prev, 4])));
        setBankPreview(null);
        toast.success("Bank account confirmed and saved.");
        setCurrentStep(5);
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (error) {
        const status = error?.response?.status;
        if (status === 400 || status === 409) setBankPreview(null);
        setBankError(
          error?.response?.data?.message ||
            "Unable to confirm bank details. Refresh to check whether they were saved before retrying.",
        );
      } finally {
        bankRequestRef.current = false;
        setIsSavingStep(false);
      }
      return;
    }

    // STEP 5 VALIDATION (Media Uploads)
    if (currentStep === 5) {
      const missing = [];
      if (uploadStates.selfie.status !== "uploaded")
        missing.push("Signatory Photo (Selfie)");
      if (uploadStates.video.status !== "uploaded")
        missing.push("Consent Video Clip");
      if (uploadStates.shop.status !== "uploaded")
        missing.push("Commercial Premise Photo");

      if (missing.length > 0) {
        toast.error(
          `Please complete all 3 required media uploads: missing ${missing.join(", ")}`,
        );
        return;
      }

      try {
        const statusRes = await getKycStatus();
        if (!statusRes?.data?.completedSteps?.includes(5)) {
          toast.error(
            "Waiting for the server to confirm all three fresh media uploads. Please try again.",
          );
          return;
        }
      } catch (err) {
        toast.error(
          parseApiError(err).message || "Unable to confirm media uploads.",
        );
        return;
      }
      setCompletedSteps((prev) => Array.from(new Set([...prev, 5])));
      toast.success("All 3 verification documents confirmed by server.");
      setCurrentStep(6);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    // STEP 6 VALIDATION (Agreement)
    if (currentStep === 6) {
      if (completedSteps.includes(6) && formData.currentAgreementAccepted) {
        setCurrentStep(7);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      if (
        !capabilities.agreement ||
        !formData.agreedTerms ||
        !formData.agreementCode ||
        !formData.agreementVersion
      ) {
        toast.error(
          "Please review and accept the current customer agreement before proceeding.",
        );
        return;
      }
      setIsSavingStep(true);
      try {
        const result = await acceptAgreement({
          accepted: true,
          agreementCode: formData.agreementCode,
          agreementVersion: formData.agreementVersion,
        });
        if (result?.data?.accepted !== true)
          throw new Error("Agreement acceptance was not confirmed");
        setFormData((prev) => ({ ...prev, currentAgreementAccepted: true }));
        setCompletedSteps((prev) => Array.from(new Set([...prev, 6])));
        toast.success("Customer agreement accepted.");
        setCurrentStep(7);
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (err) {
        const parsed = parseApiError(err);
        toast.error(parsed.message || "Failed to submit agreement.");
      } finally {
        setIsSavingStep(false);
      }
      return;
    }

    // No client-only completion fallback. The backend must confirm every step.
  };

  const handleSelectStep = (stepId) => {
    if (bankRequestRef.current || panLoading) return;
    if (isRestartFlow && stepId < 5) {
      toast.info("Steps 1–4 remain verified. Continue from Step 5.");
      return;
    }
    if (stepId > 1 && !completedSteps.includes(1)) {
      toast.error(
        "You must complete Step 1 (Basic Details) before moving to subsequent steps.",
      );
      return;
    }

    const precedingDone = steps
      .filter((s) => s.id < stepId)
      .every((s) => completedSteps.includes(s.id));

    if (!precedingDone && stepId > 1) {
      toast.error(
        `Please complete preceding steps before accessing Step ${stepId}.`,
      );
      return;
    }

    setCurrentStep(stepId);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleSubmitApplication = async () => {
    if (!formData.agreedTerms) {
      toast.error("Please agree to the customer agreement before submitting.");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await submitKycApplication({ confirm: true });
      if (!["submitted", "under_review"].includes(res?.data?.status)) {
        throw new Error(
          "The backend did not confirm KYC submission. Refresh status before retrying.",
        );
      }
      const caseId = res?.data?.caseId || res?.caseId;
      if (caseId) {
        setReferenceId(`AQP-${String(caseId).padStart(6, "0")}`);
      }

      updateUser({ kyc: { ...storedUser?.kyc, status: "submitted" } });

      setIsSubmitted(true);
      setKycStatus("submitted");
      setIsRestartFlow(false);
      if (restartFlagKey) localStorage.removeItem(restartFlagKey);
      toast.success("KYC Application submitted successfully.");
    } catch (err) {
      const parsed = parseApiError(err);
      toast.error(parsed.message || "Submission failed. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoadingKycStatus) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center gap-3 text-sm text-slate-600">
        <Loader2 className="w-5 h-5 animate-spin text-blue-600" /> Checking your
        KYC status...
      </div>
    );
  }

  if (kycStatusError) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center p-4">
        <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl p-7 shadow-sm text-center space-y-4">
          <h1 className="text-lg font-semibold text-slate-900">
            Unable to load KYC status
          </h1>
          <p className="text-sm text-slate-600">{kycStatusError}</p>
          <button
            type="button"
            onClick={handleRefreshStatus}
            className="bg-blue-600 text-white text-sm font-medium rounded-xl px-5 py-2.5 hover:bg-blue-700"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (kycStatus === "rejected") {
    return (
      <KycRejectedView
        rejectionReason={rejectionReason}
        completedSteps={completedSteps}
        onRestart={handleRestartRejectedKyc}
        isRestarting={isRestarting}
        onRefresh={handleRefreshStatus}
        onLogout={logout}
      />
    );
  }

  if (kycStatus !== "pending" && !isSubmitted) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-6 text-slate-700 gap-4">
        <h2 className="text-lg font-semibold">KYC status unavailable</h2>
        <p className="text-sm">
          We couldn't confirm your application is editable. No changes were
          made.
        </p>
        <button
          type="button"
          onClick={handleRefreshStatus}
          className="rounded-xl bg-blue-600 px-5 py-2.5 text-white text-sm"
        >
          Refresh status
        </button>
      </div>
    );
  }

  if (isSubmitted) {
    return (
      <KycSuccessView
        onCheckStatus={handleRefreshStatus}
        isCheckingStatus={isLoadingKycStatus}
        referenceId={referenceId || "—"}
        onProceedDashboard={() => {
          navigate("/user/dashboard");
        }}
      />
    );
  }

  return (
    <div className="pk-kyc-page min-h-screen bg-[#f8fafc] text-slate-800 font-sans selection:bg-blue-600 selection:text-white">
      <KycStepper
        title="Complete your KYC"
        steps={steps}
        currentStep={currentStep}
        completedSteps={completedSteps}
        onSelectStep={handleSelectStep}
        lockedBeforeStep={isRestartFlow ? 5 : 1}
        isSubmitted={isSubmitted}
      />

      <section className="pk-main-column">
        <div className="pk-layout">
          {/* Form Card Container */}
          <div className="pk-panel pk-form-card">
            {/* Card Sub-header */}
            {currentStep !== 5 && currentStep !== 6 && (
              <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
                <div className="flex items-center space-x-3">
                  <div className="p-2 rounded-lg bg-white text-blue-700 border border-slate-200 shadow-xs">
                    {React.createElement(steps[currentStep - 1].icon, {
                      className: "w-4 h-4",
                    })}
                  </div>
                  <div>
                    <span className="text-xs text-slate-500 font-medium">
                      Step {currentStep} of {steps.length}
                    </span>
                    <h2 className="text-base font-semibold text-slate-900">
                      {steps[currentStep - 1].name}
                    </h2>
                  </div>
                </div>

                <span className="text-xs text-slate-500 font-medium bg-white px-3 py-1 rounded-full border border-slate-200">
                  Verification step
                </span>
              </div>
            )}

            {/* Step Form Body */}
            <div
              key={`${currentStep}-${step1OtpPhase}`}
              className={
                currentStep === 5 || currentStep === 6
                  ? "pk-step-body p-4 sm:p-6 bg-white"
                  : "pk-step-body p-6 md:p-8 min-h-[380px] bg-white"
              }
            >
              {currentStep === 1 && !step1OtpPhase && (
                <Step1BasicDetails
                  formData={formData}
                  onChange={handleChange}
                  errors={step1Errors}
                />
              )}

              {currentStep === 1 && step1OtpPhase && (
                <Step1OtpVerification
                  otpValue={step1OtpValue}
                  deliveryMode={step1OtpMode}
                  onOtpChange={setStep1OtpValue}
                  otpTimer={step1OtpTimer}
                  onRequestOtp={handleRequestStep1Otp}
                  isRequesting={isRequestingStep1Otp}
                  onVerify={handleVerifyStep1Otp}
                  isVerifying={isVerifyingStep1Otp}
                  error={step1OtpError}
                />
              )}

              {currentStep >= 2 &&
                currentStep <= 6 &&
                capabilitiesState !== "ready" && (
                  <section className="pk-verification" role="status">
                    <span className="pk-verification-icon">
                      {capabilitiesState === "loading" ? (
                        <Loader2 className="animate-spin" />
                      ) : (
                        <RefreshCw />
                      )}
                    </span>
                    <h3>
                      {capabilitiesState === "loading"
                        ? "Checking verification availability…"
                        : "Could not load verification settings"}
                    </h3>
                    <p>
                      {capabilitiesState === "loading"
                        ? "Connecting to PayTeam. Please wait."
                        : capabilitiesError}
                    </p>
                    {capabilitiesState === "error" && (
                      <button
                        type="button"
                        className="pk-primary"
                        onClick={retryCapabilities}
                      >
                        Retry connection
                      </button>
                    )}
                  </section>
                )}

              {currentStep === 2 &&
                capabilitiesState === "ready" &&
                capabilities.aadhaar !== true &&
                !aadhaarVerified && (
                  <div className="flex justify-center mb-3">
                    <button
                      type="button"
                      className="pk-secondary"
                      onClick={retryCapabilities}
                    >
                      Refresh provider availability
                    </button>
                  </div>
                )}
              {currentStep === 2 && capabilitiesState === "ready" && (
                <Step2AadhaarAuth
                  formData={formData}
                  onChange={handleChange}
                  enabled={capabilities.aadhaar === true}
                  disclosure={capabilities.disclosures?.aadhaar}
                  authorizationUrl={authorizationUrl}
                  onTriggerOtp={handleTriggerOtp}
                  isInitiating={isInitiatingDigilocker}
                  digilockerSessionActive={otpSent}
                  onCheckStatus={() => handleCheckAadhaarStatus()}
                  isCheckingStatus={isCheckingAadhaarStatus}
                  aadhaarVerified={aadhaarVerified}
                  verifiedData={aadhaarVerifiedData}
                  sessionStatus={sessionStatus}
                  errorMessage={aadhaarErrorMessage}
                />
              )}

              {currentStep === 3 && capabilitiesState === "ready" && (
                <Step3PanVerification
                  formData={formData}
                  onChange={handleChange}
                  enabled={capabilities.pan === true}
                  disclosure={capabilities.disclosures?.pan}
                  panVerified={panVerified}
                  panLoading={panLoading}
                  onVerifyPan={handleVerifyPan}
                  panError={panError}
                />
              )}

              {currentStep === 4 && capabilitiesState === "ready" && (
                <Step4BankDetails
                  enabled={capabilities.bank === true}
                  disclosure={capabilities.disclosures?.bank}
                  busy={isSavingStep}
                  formData={formData}
                  onChange={handleChange}
                  isVerified={completedSteps.includes(4)}
                  preview={bankPreview}
                  error={bankError}
                  onVerify={handleVerifyBank}
                  onEdit={() => {
                    setBankPreview(null);
                    setBankError("");
                  }}
                />
              )}

              {currentStep === 5 && capabilitiesState === "ready" && (
                <Suspense fallback={<KycStepLoading />}>
                  <Step5MediaUploads
                    enabled={capabilities.media === true}
                    disclosure={capabilities.disclosures?.media}
                    retention={capabilities.mediaRetention}
                    videoConsentScript={capabilities.videoConsentScript}
                    onChange={handleChange}
                    formData={formData}
                    onFileUpload={handleFileUpload}
                    onNext={handleNextStep}
                    isSavingStep={isSavingStep}
                    uploadStates={uploadStates}
                  />
                </Suspense>
              )}

              {currentStep === 6 && capabilitiesState === "ready" && (
                <Suspense fallback={<KycStepLoading />}>
                  <Step6Agreements
                    enabled={capabilities.agreement === true}
                    isStepCompleted={completedSteps.includes(6)}
                    formData={formData}
                    onChange={handleChange}
                    onNext={handleNextStep}
                    isSavingStep={isSavingStep}
                  />
                </Suspense>
              )}

              {currentStep === 7 && (
                <Step7ReviewSubmit
                  isRestartFlow={isRestartFlow}
                  formData={formData}
                  onEditStep={(stepId) => handleSelectStep(stepId)}
                  onSubmitKyc={handleSubmitApplication}
                  isSubmitting={isSubmitting}
                />
              )}
            </div>

            {/* Stepper Footer Controls */}
            {!isSubmitted &&
              currentStep !== 5 &&
              currentStep !== 6 &&
              !step1OtpPhase && (
                <div className="px-6 py-4 bg-slate-50/80 border-t border-slate-200 flex items-center justify-between">
                  <div className="flex items-center justify-end space-x-3">
                    {currentStep < 7 ? (
                      <button
                        type="button"
                        onClick={handleNextStep}
                        disabled={
                          isSavingStep ||
                          (currentStep >= 2 &&
                            currentStep <= 6 &&
                            capabilitiesState !== "ready") ||
                          (currentStep === 2 && !aadhaarVerified) ||
                          (currentStep === 3 && !panVerified) ||
                          (currentStep === 4 &&
                            !completedSteps.includes(4) &&
                            (!capabilities.bank ||
                              !formData.bankConsent ||
                              !bankPreview?.previewToken))
                        }
                        className="flex items-center space-x-2 bg-blue-600 hover:bg-blue-700 active:scale-[0.99] disabled:opacity-60 text-white text-xs font-medium px-6 py-2.5 rounded-xl shadow-xs transition cursor-pointer"
                      >
                        {isSavingStep ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Saving Details...</span>
                          </>
                        ) : (
                          <>
                            <span>Continue to Step {currentStep + 1}</span>
                            <ChevronRight className="w-4 h-4" />
                          </>
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleSubmitApplication}
                        disabled={isSubmitting || !formData.agreedTerms}
                        className="flex items-center space-x-2 bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white text-xs font-medium px-7 py-2.5 rounded-xl shadow-xs transition disabled:opacity-50 cursor-pointer"
                      >
                        {isSubmitting ? (
                          <>
                            <RefreshCw className="w-4 h-4 animate-spin" />
                            <span>Submitting Application...</span>
                          </>
                        ) : (
                          <>
                            <Send className="w-4 h-4" />
                            <span>Submit Verification</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              )}
          </div>
        </div>
      </section>
    </div>
  );
}

export default KycVerificationPage;
