import { useState } from "react";
import { ShieldCheck, ArrowUpRight, RefreshCw, CheckCircle2 } from "lucide-react";
import { KycDisclosure, KycUnavailable } from "./KycDisclosure";

export function Step2AadhaarAuth({ enabled, disclosure, onTriggerOtp, isInitiating, authorizationUrl, digilockerSessionActive, onCheckStatus, isCheckingStatus, aadhaarVerified, verifiedData, sessionStatus, errorMessage }) {
  const [consent, setConsent] = useState(false);
  if (!enabled && !aadhaarVerified) return <KycUnavailable title="Aadhaar verification"/>;
  const active = digilockerSessionActive && ["pending", "processing"].includes(sessionStatus);
  const processing = sessionStatus === "processing" || sessionStatus === "verified";
  return (
    <section className="pk-verification" aria-live="polite">
      <span className="pk-verification-icon">{aadhaarVerified ? <CheckCircle2 aria-hidden="true"/> : <ShieldCheck aria-hidden="true"/>}</span>
      <h3>{aadhaarVerified ? "Aadhaar verified" : "Verify your Aadhaar"}</h3>
      <p>{aadhaarVerified ? `${verifiedData?.maskedIdentifier || "Aadhaar"} · Verification completed. Continue to Step 3.` : "Complete authorization on the DigiLocker portal. Enter your Aadhaar details only on the authorized portal. Never share your OTP with PayTeam staff."}</p>
      {!aadhaarVerified && <>
        <KycDisclosure text={disclosure} checked={consent} onChange={setConsent} disabled={isInitiating || active || processing}/>
        {!active && <button type="button" className="pk-primary" disabled={!consent || isInitiating || processing} onClick={onTriggerOtp}>{isInitiating ? "Connecting…" : processing ? "Confirming verification…" : ["failed", "expired"].includes(sessionStatus) ? "Restart DigiLocker verification" : "Start DigiLocker verification"}<ArrowUpRight size={17}/></button>}
        {active && <p>{processing ? "PayTeam is confirming your verification. Please wait…" : "Complete Aadhaar authorization in the DigiLocker window. We will check your verification automatically."}</p>}
        {active && !processing && <button type="button" className="pk-primary" disabled={!authorizationUrl || isInitiating} onClick={onTriggerOtp}>Restart DigiLocker verification <RefreshCw size={17}/></button>}
        {active && <button type="button" className="pk-secondary" disabled={isCheckingStatus || isInitiating} onClick={onCheckStatus}><RefreshCw size={16}/>{isCheckingStatus ? "Checking…" : "Check verification status"}</button>}
      </>}
      {errorMessage && <p className="pk-error" role="alert">{errorMessage}</p>}
    </section>
  );
}
export default Step2AadhaarAuth;
