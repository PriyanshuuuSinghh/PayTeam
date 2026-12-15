import { useState, useRef } from "react";
import { toast } from "sonner";
import { parseApiError } from "../../../utils/errorHandler";
import { uploadKycMedia, getMediaUploadStatus } from "../kycApi.js";
import { currentMediaState } from "../utils/kycFlow.js";

// Step 5: track each upload and recover uncertain responses from the server.
export function useMediaUploads({ consentVersion, formData, setFormData }) {
  const mediaRequestRef = useRef(false);
  const [uploadStates, setUploadStates] = useState(() => currentMediaState());

  const handleFileUpload = async (file, assetType, fieldName) => {
    if (!consentVersion || !formData.mediaConsent || mediaRequestRef.current)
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
      await uploadKycMedia(file, assetType, consentVersion);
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

  return { uploadStates, setUploadStates, handleFileUpload };
}
