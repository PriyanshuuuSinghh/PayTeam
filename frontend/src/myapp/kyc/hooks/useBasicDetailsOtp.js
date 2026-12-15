import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { parseApiError } from "../../../utils/errorHandler";
import { requestBasicDetailsOtp, verifyBasicDetailsOtp } from "../kycApi.js";

// Step 1 OTP is local to the wizard, not the global login session.
export function useBasicDetailsOtp({ setCompletedSteps, setCurrentStep }) {
  // Step 1 OTP sub-phase states
  const [step1OtpPhase, setStep1OtpPhase] = useState(false);
  const [step1OtpMode, setStep1OtpMode] = useState(null);
  const [step1OtpValue, setStep1OtpValue] = useState(["", "", "", "", "", ""]);
  const [step1OtpTimer, setStep1OtpTimer] = useState(0);
  const [isRequestingStep1Otp, setIsRequestingStep1Otp] = useState(false);
  const [isVerifyingStep1Otp, setIsVerifyingStep1Otp] = useState(false);
  const [step1OtpError, setStep1OtpError] = useState("");

  const pending = useRef(false);

  useEffect(() => {
    if (!step1OtpPhase || step1OtpTimer <= 0) return;
    const timer = setTimeout(
      () => setStep1OtpTimer((value) => Math.max(0, value - 1)),
      1000,
    );
    return () => clearTimeout(timer);
  }, [step1OtpPhase, step1OtpTimer]);

  async function requestOtp({ automatic = false } = {}) {
    if (pending.current) return;
    pending.current = true;
    setIsRequestingStep1Otp(true);
    setStep1OtpError("");

    try {
      const response = await requestBasicDetailsOtp();
      setStep1OtpMode(response.data?.deliveryMode ?? null);
      setStep1OtpTimer(60);
      setStep1OtpValue(["", "", "", "", "", ""]);
      toast.info(response.message || "Verification code requested.");
    } catch (error) {
      const parsed = parseApiError(error);
      if (parsed.type === "RATE_LIMIT") {
        if (!automatic) {
          setStep1OtpError("Please wait before requesting another OTP.");
          toast.error("Please wait before requesting another OTP.");
        }
      } else {
        toast.error(
          parsed.message ||
            (automatic
              ? "Failed to auto-request OTP."
              : "Failed to request OTP. Please try again."),
        );
      }
    } finally {
      pending.current = false;
      setIsRequestingStep1Otp(false);
    }
  }

  async function startStep1Otp() {
    setStep1OtpPhase(true);
    setStep1OtpMode(null);
    setStep1OtpTimer(0);
    setStep1OtpValue(["", "", "", "", "", ""]);
    setStep1OtpError("");
    window.scrollTo({ top: 0, behavior: "smooth" });
    await requestOtp({ automatic: true });
  }

  // Step 1: Verify OTP
  const handleVerifyStep1Otp = async () => {
    if (pending.current) return;
    const otp = step1OtpValue.join("");
    if (otp.length !== 6) {
      setStep1OtpError("Please enter all 6 digits of the OTP.");
      return;
    }
    pending.current = true;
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
      pending.current = false;
      setIsVerifyingStep1Otp(false);
    }
  };

  return {
    step1OtpPhase,
    step1OtpMode,
    step1OtpValue,
    setStep1OtpValue,
    step1OtpTimer,
    isRequestingStep1Otp,
    isVerifyingStep1Otp,
    step1OtpError,
    handleRequestStep1Otp: () => requestOtp(),
    handleVerifyStep1Otp,
    startStep1Otp,
  };
}
