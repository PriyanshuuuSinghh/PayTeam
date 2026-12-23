import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { LockKeyhole, Mail, ShieldCheck } from "lucide-react";
import { ErrorAlert } from "../../components/common/ErrorAlert";
import { parseApiError } from "../../utils/errorHandler";
import { forgotPassword, verifyRecoveryOtp, resetPassword } from "../../myapp/auth/authApi.js";
import OtpDialog from "./OtpDialog";
import { AuthShell, AuthHeading, AuthField, AuthButton, AuthSuccess } from "./AuthShell";
import {
  isResetToken, readRecoveryResponse, validateRecoveryPassword, confirmPasswordReset,
  confirmRecoveryOtp, RECOVERY_OTP_SECONDS,
} from "./passwordRecovery.js";

const COOLDOWN_MS = 45000;
const validationError = (message) => ({ type: "VALIDATION_ERROR", title: "Check your details", message });

export function ForgotPasswordPage() {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const urlToken = params.get("token");
  const [token, setToken] = useState(() => isResetToken(urlToken) ? urlToken : "");
  const [step, setStep] = useState(() => isResetToken(urlToken) ? "otp" : "request");
  const [identifier, setIdentifier] = useState("");
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [deadline, setDeadline] = useState(0);
  const [otpDeadline, setOtpDeadline] = useState(0);
  const [now, setNow] = useState(Date.now);
  const busyRef = useRef(false);
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  const otpRemaining = Math.max(0, Math.ceil((otpDeadline - now) / 1000));

  // Do not keep a bearer reset token in the visible URL/history or pass it to
  // other routes. Capture it in this page's memory, then replace the URL.
  useEffect(() => {
    if (urlToken === null) return;
    if (isResetToken(urlToken)) {
      setToken(urlToken);
      setOtpDeadline(Date.now() + RECOVERY_OTP_SECONDS * 1000);
      setStep("otp");
      setError(null);
    } else {
      setToken("");
      setOtpDeadline(0);
      setStep("request");
      setError(validationError("This recovery link is invalid. Request a verification code."));
    }
    setOtp("");
    setPassword("");
    setConfirmation("");
    navigate({ pathname: location.pathname, search: "" }, { replace: true });
  }, [urlToken, location.pathname, navigate]);

  useEffect(() => {
    if (!deadline && !otpDeadline) return;
    const update = () => {
      const time = Date.now();
      setNow(time);
      if (deadline && time >= deadline) setDeadline(0);
      if (otpDeadline && time >= otpDeadline) setOtpDeadline(0);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [deadline, otpDeadline]);

  function clearCredentials() {
    setToken("");
    setOtpDeadline(0);
    setOtp("");
    setPassword("");
    setConfirmation("");
  }

  async function execute(action, { issuing = false } = {}) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(parseApiError(err));
      if (issuing && err?.response?.status === 429) {
        const retry = Number(err.response.headers?.["retry-after"]);
        if (Number.isFinite(retry) && retry > 0) {
          const time = Date.now();
          setNow(time);
          setDeadline((current) => Math.max(current, time + retry * 1000));
        }
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function requestRecovery(event) {
    event?.preventDefault();
    if (busyRef.current || Date.now() < deadline) return;
    const value = identifier.trim();
    if (!value) {
      setError(validationError("Enter your registered email or mobile number."));
      return;
    }
    return execute(async () => {
      // A timeout is ambiguous: the provider may already have received the
      // request. Prevent immediate duplicate SMS submissions.
      const requestedAt = Date.now();
      setNow(requestedAt);
      setDeadline(requestedAt + COOLDOWN_MS);
      const result = readRecoveryResponse(await forgotPassword(value));
      clearCredentials();
      setToken(result.token);
      setOtpDeadline(requestedAt + RECOVERY_OTP_SECONDS * 1000);
      setStep(result.step);
    }, { issuing: true });
  }

  function restart() {
    if (busyRef.current) return;
    clearCredentials();
    setError(null);
    setStep("request");
  }

  function submitOtp(event) {
    event.preventDefault();
    if (busyRef.current || Date.now() >= otpDeadline || !/^\d{6}$/.test(otp)) return;
    return execute(async () => {
      setStep(confirmRecoveryOtp(await verifyRecoveryOtp({ token, otp })));
    });
  }

  function submitReset(event) {
    event.preventDefault();
    if (busyRef.current || step !== "reset" || Date.now() >= otpDeadline) return;
    const problem = validateRecoveryPassword({ token, otp, password, confirmation });
    if (problem) {
      setError(validationError(problem));
      return;
    }
    return execute(async () => {
      confirmPasswordReset(await resetPassword({ token, otp, password }));
      clearCredentials();
      setStep("success");
    });
  }

  return (
    <AuthShell mode="recovery" verification={step === "otp"}>
      {(step === "request" || step === "otp") && (
        <>
          <AuthHeading title="Forgot password?" description="Enter the email or mobile number registered to your PayTeam account." />
          <form className="pt-form" onSubmit={requestRecovery} noValidate>
            {step === "request" && <ErrorAlert error={error} onDismiss={() => setError(null)} />}
            <AuthField id="forgot-identifier" label="Email or mobile number" icon={Mail}
              value={identifier} onChange={(event) => setIdentifier(event.target.value)}
              autoComplete="username" autoCapitalize="none" spellCheck={false}
              placeholder="Enter your email or mobile" disabled={busy || step === "otp"} required />
            <AuthButton busy={busy} disabled={remaining > 0 || step === "otp"}>
              {busy ? "Requesting recovery…" : remaining ? `Try again in ${remaining}s` : "Send verification code"}
            </AuthButton>
            <p className="pt-note">If your account is eligible, an OTP will be sent to your registered, verified mobile number.</p>
          </form>
        </>
      )}
      {step === "otp" && (
        <OtpDialog mode="recovery" otp={otp} setOtp={setOtp}
          remaining={otpRemaining} duration={RECOVERY_OTP_SECONDS} resendWait={remaining}
          busy={busy} error={error} dismissError={() => setError(null)}
          onVerify={submitOtp} onResend={identifier.trim() ? requestRecovery : undefined}
          onBack={restart} />
      )}
      {step === "reset" && (
        <>
          <AuthHeading title="Set a new password" description="Your verification code has been confirmed. Choose a new password for your PayTeam account." />
          <form className="pt-form" onSubmit={submitReset} noValidate>
            <ErrorAlert error={error} onDismiss={() => setError(null)} />
            <AuthField id="new-password" label="New password" icon={LockKeyhole} type="password"
              value={password} onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password" placeholder="At least 8 characters" disabled={busy} required />
            <AuthField id="confirm-password" label="Confirm new password" icon={ShieldCheck} type="password"
              value={confirmation} onChange={(event) => setConfirmation(event.target.value)}
              autoComplete="new-password" placeholder="Re-enter new password" disabled={busy} required />
            <AuthButton busy={busy} disabled={!otpRemaining}>{busy ? "Updating password…" : "Reset password"}</AuthButton>
            <p className="pt-note">{otpRemaining ? `Complete your reset within ${Math.floor(otpRemaining / 60)}:${String(otpRemaining % 60).padStart(2, "0")}.` : "Verification expired. Request a new code."}</p>
            {identifier.trim() && (
              <button type="button" className="pt-link pt-recovery-action"
                disabled={busy || remaining > 0} onClick={requestRecovery}>
                {remaining ? `Resend code in ${remaining}s` : "Resend code"}
              </button>
            )}
            <button type="button" className="pt-link pt-recovery-action" disabled={busy} onClick={restart}>Start over</button>
          </form>
        </>
      )}
      {step === "success" && (
        <AuthSuccess title="Password updated" description="Sign in with your new password to access your PayTeam account." />
      )}
      <p className="pt-switch"><Link to="/login" className="pt-link">Back to sign in</Link></p>
    </AuthShell>
  );
}

export default ForgotPasswordPage;
