import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, KeyRound, LockKeyhole, Mail, RotateCw, ShieldCheck } from "lucide-react";
import { ErrorAlert } from "../../components/common/ErrorAlert";
import { AuthButton, AuthField, AuthHeading, AuthSuccess } from "./AuthShell";
import { RECOVERY_OTP_SECONDS } from "./passwordRecovery.js";

const formatTime = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const digits = (value) => value.replace(/\D/g, "").slice(0, 6);

function StepHeading({ icon: Icon, title, description }) {
  return (
    <>
      <div className="pt-otp-icon pt-recovery-icon" aria-hidden="true">
        <Icon size={30} strokeWidth={1.7} />
      </div>
      <AuthHeading title={title} description={description} />
    </>
  );
}

function ResendCode({ busy, remaining, onResend }) {
  return (
    <button type="button" className="pt-link pt-recovery-action"
      disabled={busy || remaining > 0} onClick={onResend}>
      <RotateCw size={14} aria-hidden="true" />
      {remaining ? `Resend code in ${remaining}s` : "Resend code"}
    </button>
  );
}

// Presentation only. All recovery credentials, cooldowns, transitions and API
// authorization remain in ForgotPasswordPage and the existing server.
export default function RecoverySteps({
  step, identifier, setIdentifier, otp, setOtp,
  password, setPassword, confirmation, setConfirmation,
  error, dismissError, busy, remaining, otpRemaining,
  requestRecovery, submitOtp, submitReset, restart,
}) {
  const container = useRef(null);
  // Keep focus on the new step, but don't steal it after each timer tick or retry.
  const focusedStep = useRef(step === "request" ? "request" : null);
  const otpReady = step !== "otp" || otpRemaining > 0;
  useEffect(() => {
    if (busy || !otpReady || focusedStep.current === step) return;
    const target = container.current?.querySelector(
      step === "otp" ? "#recovery-otp:not(:disabled)" :
      step === "reset" ? "#new-password:not(:disabled)" :
      step === "success" ? ".pt-recovery-signin" : "#forgot-identifier"
    );
    if (target) {
      focusedStep.current = step;
      target.focus({ preventScroll: true });
    }
  }, [step, busy, otpReady]);
  const canResend = Boolean(identifier.trim());

  return (
    <div ref={container} className="pt-recovery-steps">
      <div key={step} className="pt-recovery-step" data-step={step}>
        {step === "request" && (
          <>
            <StepHeading icon={LockKeyhole} title="Forgot password?"
              description="Enter your registered email or mobile number." />
            <form className="pt-form" onSubmit={requestRecovery} noValidate>
              <ErrorAlert error={error} onDismiss={dismissError} />
              <AuthField id="forgot-identifier" label="Email or mobile number" icon={Mail}
                value={identifier} onChange={(event) => setIdentifier(event.target.value)}
                autoComplete="username" autoCapitalize="none" spellCheck={false}
                placeholder="Enter your email or mobile" disabled={busy} required />
              <AuthButton busy={busy} disabled={remaining > 0}>
                {busy ? "Requesting code…" : remaining ? `Try again in ${remaining}s` : "Send OTP"}
              </AuthButton>
              <p className="pt-note">If your account is eligible, a code will be sent to your registered, verified mobile number.</p>
            </form>
          </>
        )}
        {step === "otp" && (
          <>
            <StepHeading icon={ShieldCheck} title="Verify OTP"
              description="Enter the six-digit verification code." />
            <form className="pt-form" onSubmit={submitOtp} noValidate>
              <ErrorAlert error={error} onDismiss={dismissError} />
              <div className="pt-field">
                <label htmlFor="recovery-otp">Verification code</label>
                <div className="pt-otp-code">
                  <input id="recovery-otp" type="text" inputMode="numeric"
                    autoComplete="one-time-code" value={otp}
                    onChange={(event) => setOtp(digits(event.target.value))}
                    onPaste={(event) => {
                      event.preventDefault();
                      setOtp(digits(event.clipboardData.getData("text")));
                    }}
                    disabled={busy || otpRemaining === 0}
                    aria-describedby="pt-recovery-expiry" />
                  {Array.from({ length: 6 }, (_, i) => (
                    <span aria-hidden="true" key={i}
                      className={`pt-otp-cell ${otp[i] ? "is-filled" : ""} ${i === Math.min(otp.length, 5) ? "is-current" : ""}`}>
                      {otp[i] || "–"}
                    </span>
                  ))}
                </div>
              </div>
              <div className="pt-otp-meta" id="pt-recovery-expiry">
                <span>{otpRemaining ? "Code expires in" : "Code expired. Request a new code."}</span>
                <strong>{formatTime(otpRemaining)}</strong>
              </div>
              <div className="pt-otp-progress" aria-hidden="true">
                <span style={{ transform: `scaleX(${Math.min(1, Math.max(0, otpRemaining / RECOVERY_OTP_SECONDS))})` }} />
              </div>
              <AuthButton busy={busy} disabled={!otpRemaining || otp.length !== 6}>
                {busy ? "Please wait…" : "Verify OTP"}
              </AuthButton>
              <div className="pt-recovery-actions">
                {canResend && <ResendCode busy={busy} remaining={remaining} onResend={requestRecovery} />}
                <button type="button" className="pt-link pt-recovery-action" disabled={busy} onClick={restart}>
                  {canResend ? "Change email or mobile number" : "Request a new code"}
                </button>
              </div>
            </form>
          </>
        )}
        {step === "reset" && (
          <>
            <StepHeading icon={KeyRound} title="Create new password"
              description="Choose a new password for your PayTeam account." />
            <form className="pt-form" onSubmit={submitReset} noValidate>
              <ErrorAlert error={error} onDismiss={dismissError} />
              <AuthField id="new-password" label="New password" icon={LockKeyhole} type="password"
                value={password} onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password" placeholder="At least 8 characters" disabled={busy} required />
              <AuthField id="confirm-password" label="Confirm password" icon={ShieldCheck} type="password"
                value={confirmation} onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="new-password" placeholder="Re-enter new password" disabled={busy} required />
              <AuthButton busy={busy} disabled={!otpRemaining}>{busy ? "Please wait…" : "Reset password"}</AuthButton>
              <p className="pt-note">{otpRemaining ? `Verification expires in ${formatTime(otpRemaining)}` : "Verification expired. Request a new code."}</p>
              <div className="pt-recovery-actions">
                {canResend && <ResendCode busy={busy} remaining={remaining} onResend={requestRecovery} />}
                <button type="button" className="pt-link pt-recovery-action" disabled={busy} onClick={restart}>Start over</button>
              </div>
            </form>
          </>
        )}
        {step === "success" && (
          <>
            <AuthSuccess title="Password updated!"
              description="Sign in with your new password to access your PayTeam account." />
            <Link to="/login" className="pt-primary pt-recovery-signin">Sign in</Link>
          </>
        )}
      </div>
      {step !== "success" && (
        <p className="pt-switch">
          <Link to="/login" className="pt-link pt-recovery-back"><ArrowLeft size={16} aria-hidden="true" /> Back to sign in</Link>
        </p>
      )}
    </div>
  );
}
