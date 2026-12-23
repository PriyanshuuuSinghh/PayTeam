import { useEffect, useState } from "react";
import { getAgreementDetails } from "../kycApi.js";
import { parseApiError } from "../../../utils/errorHandler";
export function Step6Agreements({
  isStepCompleted,
  formData,
  onChange,
  onNext,
  isSavingStep,
}) {
  const [document, setDocument] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    getAgreementDetails()
      .then((r) => {
        if (!cancelled) {
          if (
            !r?.data?.content ||
            !r.data.agreementCode ||
            !r.data.agreementVersion
          )
            throw new Error("Agreement unavailable");
          setDocument(r.data);
          onChange("agreementCode", r.data.agreementCode);
          onChange("agreementVersion", r.data.agreementVersion);
          onChange(
            "currentAgreementAccepted",
            Boolean(isStepCompleted && r.data.isAccepted),
          );
          onChange(
            "agreedTerms",
            Boolean(isStepCompleted && r.data.isAccepted),
          );
        }
      })
      .catch((err) => {
        if (!cancelled)
          setError(parseApiError(err).message || "Agreement unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [isStepCompleted, onChange]);
  const confirmed = Boolean(isStepCompleted && document?.isAccepted);
  return (
    <section className="space-y-4">
      <header className="pk-section-head">
        <h3>{document?.title || "Customer agreement"}</h3>
        <p>
          {document
            ? `Version ${document.agreementVersion}`
            : error
              ? "Agreement unavailable"
              : "Loading agreement…"}
        </p>
      </header>
      {error && (
        <p className="pk-error" role="alert">
          {error}
        </p>
      )}
      {document && (
        <>
          <div className="pk-panel pk-agreement-text" tabIndex={0}>
            {document.content}
          </div>
          {!confirmed && (
            <label className="pk-consent">
              <input
                type="checkbox"
                checked={Boolean(formData.agreedTerms)}
                onChange={(e) => onChange("agreedTerms", e.target.checked)}
                disabled={isSavingStep}
              />
              I have read and accept this agreement.
            </label>
          )}
        </>
      )}
      <div className="pk-step-actions !justify-end">
        <button
          type="button"
          className="pk-primary"
          disabled={isSavingStep || !document || (!confirmed && !formData.agreedTerms)}
          onClick={onNext}
        >
          {isSavingStep ? "Saving…" : "Continue to review"}
        </button>
      </div>
    </section>
  );
}
export default Step6Agreements;
