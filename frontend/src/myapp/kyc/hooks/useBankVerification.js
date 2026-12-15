import { useState, useRef } from "react";
import { toast } from "sonner";
import { parseApiError } from "../../../utils/errorHandler";
import { verifyBankDetails, confirmBankDetails } from "../kycApi.js";

// Step 4: verify first, let the customer review, then confirm.
export function useBankVerification({
  consentVersion,
  formData,
  setFormData,
  completedSteps,
  setCompletedSteps,
  setCurrentStep,
  setIsSavingStep,
}) {
  const [bankPreview, setBankPreview] = useState(null);
  const [bankError, setBankError] = useState("");
  const bankRequestRef = useRef(false);

  function resetBankPreview() {
    setBankPreview(null);
    setBankError("");
  }

  const handleVerifyBank = async () => {
    if (
      !consentVersion ||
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
        consentVersion,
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

  const handleConfirmBank = async () => {
    if (
      !consentVersion ||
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
        consentVersion,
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
  };

  return {
    bankPreview,
    bankError,
    bankRequestRef,
    resetBankPreview,
    handleVerifyBank,
    handleConfirmBank,
  };
}
