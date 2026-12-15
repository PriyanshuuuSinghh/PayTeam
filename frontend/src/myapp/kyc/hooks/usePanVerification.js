import { useState } from "react";
import { toast } from "sonner";
import { parseApiError } from "../../../utils/errorHandler";
import { verifyPanDetails } from "../kycApi.js";

// Owns Step 3 verification and its loading/error state.
export function usePanVerification({
  consentVersion,
  formData,
  setFormData,
  setCompletedSteps,
}) {
  const [panLoading, setPanLoading] = useState(false);
  const [panError, setPanError] = useState("");

  const handleVerifyPan = async () => {
    if (!consentVersion || panLoading) return;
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
        consentVersion,
      });
      // The backend returns this result only after committing Step 3.
      if (
        data?.status !== "verified" ||
        data.developmentOnly === true ||
        data.stepNumber !== 3 ||
        !Number.isInteger(data.steps_completed) ||
        data.steps_completed < 3
      ) {
        throw new Error("PAN completion was not confirmed by the backend");
      }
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

  return { panLoading, panError, handleVerifyPan };
}
