import { useEffect, useState } from "react";
import { ShieldCheck, ArrowUpRight, RefreshCw, CheckCircle2 } from "lucide-react";
import { KycDisclosure, KycUnavailable } from "../components/KycDisclosure";
import { getVerifiedAadhaarDetails } from "../kycApi.js";

// Mounted only after backend-confirmed verification. DOB and address stay in
// component memory and are discarded when leaving this step.
function VerifiedAadhaarDetails({ fallbackMask }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({ status: "loading", data: null });
  useEffect(() => {
    const controller = new AbortController();
    setResult({ status: "loading", data: null });
    getVerifiedAadhaarDetails(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        const data = response?.data;
        if (
          response?.success !== true ||
          typeof data?.verifiedName !== "string" ||
          !data.verifiedName.trim() ||
          !/^•••• •••• \d{4}$/.test(data.maskedIdentifier || "") ||
          !/^\d{4}-\d{2}-\d{2}$/.test(data.dateOfBirth || "") ||
          typeof data.address !== "string" ||
          !data.address.trim()
        ) {
          throw new Error("Invalid verified details response");
        }
        setResult({ status: "ready", data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ status: "error", data: null });
      });
    return () => controller.abort();
  }, [attempt]);

  if (result.status !== "ready")
    return (
      <div
        className="w-full rounded-xl border border-slate-200 bg-white/80 p-4 text-left"
        aria-busy={result.status === "loading"}
      >
        {/^•••• •••• \d{4}$/.test(fallbackMask || "") && <p>Aadhaar: {fallbackMask}</p>}
        {result.status === "loading" ? (
          <p>Loading your verified identity details…</p>
        ) : (
          <>
            <p>Verification is complete. Your saved details are temporarily unavailable.</p>
            <button
              type="button"
              className="pk-secondary mt-3"
              onClick={() => setAttempt((value) => value + 1)}
            >
              <RefreshCw size={16} /> Retry details
            </button>
          </>
        )}
      </div>
    );

  const { verifiedName, maskedIdentifier, dateOfBirth, address } = result.data;
  const dob = new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${dateOfBirth}T00:00:00Z`));
  return (
    <div className="w-full rounded-2xl border border-slate-200 bg-white/80 p-5 text-left shadow-sm">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div>
          <h4 className="font-semibold text-slate-900">Verified identity details</h4>
          <p>Retrieved through DigiLocker</p>
        </div>
        <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
          Verified
        </span>
      </div>
      <dl className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2 min-w-0">
          <dt className="text-xs font-medium text-slate-500">Full name</dt>
          <dd className="mt-1 break-words text-base font-semibold text-slate-900">
            {verifiedName}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">Aadhaar number</dt>
          <dd className="mt-1 font-semibold text-slate-900">{maskedIdentifier}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-slate-500">Date of birth</dt>
          <dd className="mt-1 font-semibold text-slate-900">{dob}</dd>
        </div>
        <div className="sm:col-span-2 min-w-0">
          <dt className="text-xs font-medium text-slate-500">Verified address</dt>
          <dd className="mt-1 break-words text-sm leading-relaxed text-slate-900">{address}</dd>
        </div>
      </dl>
      <div className="mt-4 flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
        <ShieldCheck className="shrink-0" size={16} />
        <span>These verified details are securely stored and read-only.</span>
      </div>
    </div>
  );
}

export function Step2AadhaarAuth({
  enabled,
  disclosure,
  onTriggerOtp,
  isInitiating,
  authorizationUrl,
  digilockerSessionActive,
  onCheckStatus,
  isCheckingStatus,
  aadhaarVerified,
  verifiedData,
  sessionStatus,
  errorMessage,
}) {
  const [consent, setConsent] = useState(false);
  if (!enabled && !aadhaarVerified) return <KycUnavailable title="Aadhaar verification" />;
  const active = digilockerSessionActive && ["pending", "processing"].includes(sessionStatus);
  const processing = sessionStatus === "processing" || sessionStatus === "verified";
  return (
    <section className="pk-verification" aria-live="polite">
      <span className="pk-verification-icon">
        {aadhaarVerified ? <CheckCircle2 aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
      </span>
      <h3>{aadhaarVerified ? "Aadhaar verified" : "Verify your Aadhaar"}</h3>
      <p>
        {aadhaarVerified
          ? "Verification completed. Review your details before continuing to Step 3."
          : "Complete authorization on the DigiLocker portal. Enter your Aadhaar details only on the authorized portal. Never share your OTP with PayTeam staff."}
      </p>
      {aadhaarVerified && <VerifiedAadhaarDetails fallbackMask={verifiedData?.maskedIdentifier} />}
      {!aadhaarVerified && (
        <>
          <KycDisclosure
            text={disclosure}
            checked={consent}
            onChange={setConsent}
            disabled={isInitiating || active || processing}
          />
          {!active && (
            <button
              type="button"
              className="pk-primary"
              disabled={!consent || isInitiating || processing}
              onClick={onTriggerOtp}
            >
              {isInitiating
                ? "Connecting…"
                : processing
                  ? "Confirming verification…"
                  : ["failed", "expired"].includes(sessionStatus)
                    ? "Restart DigiLocker verification"
                    : "Start DigiLocker verification"}
              <ArrowUpRight size={17} />
            </button>
          )}
          {active && (
            <p>
              {processing
                ? "PayTeam is confirming your verification. Please wait…"
                : "Complete Aadhaar authorization in the DigiLocker window. We will check your verification automatically."}
            </p>
          )}
          {active && !processing && (
            <button
              type="button"
              className="pk-primary"
              disabled={!authorizationUrl || isInitiating}
              onClick={onTriggerOtp}
            >
              Restart DigiLocker verification <RefreshCw size={17} />
            </button>
          )}
          {active && (
            <button
              type="button"
              className="pk-secondary"
              disabled={isCheckingStatus || isInitiating}
              onClick={onCheckStatus}
            >
              <RefreshCw size={16} />
              {isCheckingStatus ? "Checking…" : "Check verification status"}
            </button>
          )}
        </>
      )}
      {errorMessage && (
        <p className="pk-error" role="alert">
          {errorMessage}
        </p>
      )}
    </section>
  );
}
export default Step2AadhaarAuth;
