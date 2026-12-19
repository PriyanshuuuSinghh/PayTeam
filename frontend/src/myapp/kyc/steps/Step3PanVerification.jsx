import { useState } from "react";
import { CreditCard, CheckCircle2 } from "lucide-react";
import { KycDisclosure, KycUnavailable } from "../components/KycDisclosure";

export function Step3PanVerification({
  enabled,
  disclosure,
  formData,
  onChange,
  panVerified,
  panLoading,
  onVerifyPan,
  panError,
}) {
  const [consent, setConsent] = useState(false);
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  if (!enabled && !panVerified)
    return <KycUnavailable title="PAN verification" />;
  return (
    <section className="pk-verification" aria-live="polite">
      <span className="pk-verification-icon">
        {panVerified ? (
          <CheckCircle2 aria-hidden="true" />
        ) : (
          <CreditCard aria-hidden="true" />
        )}
      </span>
      <h3>{panVerified ? "PAN verified" : "Verify your PAN"}</h3>
      <p>
        {panVerified
          ? formData.panMasked || "Verification confirmed by PayTeam."
          : "Your PAN name must match the verified Aadhaar name."}
      </p>
      {panVerified && (
        <div className="pk-panel pk-upload w-full text-left" role="status">
          <strong>PAN verification successful</strong>
          {formData.panName && (
            <p>
              Verified name: <strong>{formData.panName}</strong>
            </p>
          )}
          {formData.panMasked && (
            <p>
              Verified PAN: <strong>{formData.panMasked}</strong>
            </p>
          )}
          <p>Click Continue to Step 4 when you are ready.</p>
        </div>
      )}
      {!panVerified && (
        <>
          <label className="pk-field">
            PAN number
            <input
              type="text"
              inputMode="text"
              autoComplete="off"
              maxLength={10}
              value={formData.panNumber || ""}
              onChange={(e) =>
                onChange(
                  "panNumber",
                  e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""),
                )
              }
              disabled={panLoading}
              placeholder="Enter PAN number"
              aria-describedby={panError ? "pan-verification-error" : undefined}
            />
          </label>
          <label className="pk-field">
            Name as on PAN
            <input
              type="text"
              autoComplete="name"
              maxLength={100}
              value={formData.panHolderName || ""}
              onChange={(e) => onChange("panHolderName", e.target.value)}
              disabled={panLoading}
              placeholder="Enter name exactly as printed on PAN"
            />
          </label>
          <label className="pk-field">
            Date of birth
            <input
              type="date"
              autoComplete="bday"
              max={today}
              value={formData.panDob || ""}
              onChange={(e) => onChange("panDob", e.target.value)}
              disabled={panLoading}
            />
          </label>
          <KycDisclosure
            text={disclosure}
            checked={consent}
            onChange={setConsent}
            disabled={panLoading}
          />
          <button
            type="button"
            className="pk-primary"
            disabled={
              !consent ||
              panLoading ||
              !/^[A-Z]{5}\d{4}[A-Z]$/.test(formData.panNumber || "") ||
              !(formData.panHolderName || "").trim() ||
              !formData.panDob
            }
            onClick={onVerifyPan}
          >
            {panLoading ? "Verifying…" : "Verify PAN"}
          </button>
        </>
      )}
      {panError && (
        <p id="pan-verification-error" className="pk-error" role="alert">
          {panError}
        </p>
      )}
    </section>
  );
}
export default Step3PanVerification;
