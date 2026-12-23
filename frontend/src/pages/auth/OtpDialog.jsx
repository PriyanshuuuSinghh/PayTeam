import { useEffect, useRef, useState } from "react";
import { RotateCw, ShieldCheck, X } from "lucide-react";
import { ErrorAlert } from "../../components/common/ErrorAlert";
import { AuthButton, AuthSuccess } from "./AuthShell";

const formatTime = (s) =>
  `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export default function OtpDialog({
  mode = "login",
  otp,
  setOtp,
  remaining,
  duration,
  resendWait,
  busy,
  error,
  dismissError,
  onVerify,
  onResend,
  onBack,
  success,
  deliveryMode,
}) {
  const registration = mode === "register";
  const recovery = mode === "recovery";
  const inputId = recovery ? "recovery-otp" : registration ? "register-otp" : "login-otp";
  const dialog = useRef(null);
  const input = useRef(null);
  const [closing, setClosing] = useState(false);
  const exitTimer = useRef(null);
  const requestClose = () => {
    if (busy || success || closing) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      onBack();
      return;
    }
    setClosing(true);
    // Keep the fallback aligned with the CSS exit duration (300ms).
    exitTimer.current = setTimeout(onBack, 300);
  };
  useEffect(() => () => clearTimeout(exitTimer.current), []);
  useEffect(() => {
    if (
      !success ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const timer = setTimeout(() => setClosing(true), 550);
    return () => clearTimeout(timer);
  }, [success]);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    input.current?.focus();
    return () => {
      if (element.open) element.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={`pt-otp-dialog ${closing ? "pt-closing" : ""}`}
      aria-labelledby="pt-otp-title"
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
    >
      {success ? (
        <AuthSuccess
          id="pt-otp-title"
          title={registration ? "Account created" : "You're signed in"}
          description={registration ? "Opening the sign-in page…" : "Opening your PayTeam account…"}
        />
      ) : (
        <>
          <button
            type="button"
            className="pt-dialog-close"
            aria-label="Close verification"
            disabled={busy || closing}
            onClick={requestClose}
          >
            <X size={21} />
          </button>
          <div className="pt-otp-icon">
            <ShieldCheck size={36} strokeWidth={1.6} />
          </div>
          <div className="pt-heading">
            <h1 id="pt-otp-title">{recovery ? "Verify recovery code" : registration ? "Verify registration" : "Verify sign-in"}</h1>
            <p>
              {recovery ? "Enter your six-digit code to reset your password." : registration
                ? "Enter your six-digit code to create your account."
                : "Enter your six-digit code to finish signing in."}
            </p>
          </div>
          <form className="pt-form" onSubmit={onVerify}>
            <ErrorAlert error={error} onDismiss={dismissError} />
            <div className="pt-field">
              <label htmlFor={inputId}>Verification code</label>
              <div className="pt-otp-code">
                <input
                  ref={input}
                  id={inputId}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={otp}
                  onChange={(event) =>
                    setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  onPaste={(event) => {
                    event.preventDefault();
                    setOtp(
                      event.clipboardData
                        .getData("text")
                        .replace(/\D/g, "")
                        .slice(0, 6),
                    );
                  }}
                  disabled={busy || closing || remaining === 0}
                  aria-describedby="pt-otp-expiry"
                />
                {Array.from({ length: 6 }, (_, i) => (
                  <span
                    aria-hidden="true"
                    key={i}
                    className={`pt-otp-cell ${otp[i] ? "is-filled" : ""} ${i === Math.min(otp.length, 5) ? "is-current" : ""}`}
                  >
                    {otp[i] || "–"}
                  </span>
                ))}
              </div>
            </div>
            <div className="pt-otp-meta" id="pt-otp-expiry">
              <span>
                {remaining ? "Code expires in" : recovery ? "Code expired. Request a new code." : registration ? "Code expired. Start registration again." : "Code expired. Sign in again."}
              </span>
              <strong>{formatTime(remaining)}</strong>
            </div>
            <div className="pt-otp-progress" aria-hidden="true">
              <span
                style={{
                  transform: `scaleX(${Math.min(1, Math.max(0, remaining / Math.max(duration, 1)))})`,
                }}
              />
            </div>
            <AuthButton
              busy={busy}
              disabled={closing || remaining === 0 || otp.length !== 6}
            >
              {busy ? "Verifying…" : recovery ? "Verify code" : registration ? "Verify and create account" : "Verify and sign in"}
            </AuthButton>
            {onResend && <div className="pt-otp-actions">
              <button
                type="button"
                disabled={busy || closing || resendWait > 0 || (!recovery && remaining === 0)}
                onClick={onResend}
              >
                <RotateCw size={14} />{" "}
                {resendWait ? `Resend in ${resendWait}s` : "Resend code"}
              </button>
            </div>}
            {deliveryMode === "development_console" && (
              <p className="pt-note">
                Use the code from the backend terminal for this development
                session.
              </p>
            )}
            {deliveryMode === "sms" && (
              <p className="pt-note">
                {registration
                  ? "Check your mobile phone for the verification code."
                  : "Check the mobile number registered to your account."}
              </p>
            )}
          </form>
        </>
      )}
    </dialog>
  );
}
