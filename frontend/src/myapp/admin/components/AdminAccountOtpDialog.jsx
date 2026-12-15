import { useEffect, useId, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import api from "../../../api/axios";
import { Button } from "../../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";

const profileFields = [
  ["name", "Full name", "text", 100],
  ["email", "Email address", "email", 254],
  ["mobile", "Mobile number", "tel", 20],
  ["shopname", "Business / shop", "text", 150],
  ["address", "Operating address", "text", 255],
  ["city", "City", "text", 100],
  ["state", "State", "text", 100],
  ["pincode", "PIN code", "text", 6],
];
const passwordFields = [
  ["currentPassword", "Current password", "current-password"],
  ["newPassword", "New password", "new-password"],
  ["confirmPassword", "Confirm password", "new-password"],
];

function PasswordField({ name, label, autoComplete, value, onChange }) {
  const inputId = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="font-medium">
        {label}
      </label>
      <div className="relative">
        <Input
          id={inputId}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          value={value ?? ""}
          onChange={onChange}
          required
          className="pr-10"
        />
        <button
          type="button"
          aria-label={(visible ? "Hide " : "Show ") + label.toLowerCase()}
          className="absolute right-1 top-1 grid size-7 place-items-center rounded-md text-slate-500 hover:bg-slate-100"
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? (
            <EyeOff size={17} aria-hidden="true" />
          ) : (
            <Eye size={17} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}

export default function AdminAccountOtpDialog({
  purpose,
  profile,
  onClose,
  onSaved,
}) {
  const password = purpose === "password";
  const [fields, setFields] = useState(() =>
    password
      ? {}
      : Object.fromEntries(
          profileFields.map(([key]) => [key, profile[key] ?? ""]),
        ),
  );
  const [challenge, setChallenge] = useState(null);
  const [otp, setOtp] = useState("");
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const mobile = String(profile.mobile || "").replace(/\D/g, "");
  const masked =
    challenge?.maskedMobile ??
    (mobile.length >= 10 ? "••••••" + mobile.slice(-4) : null);
  const remaining = challenge
    ? Math.max(0, Math.ceil((challenge.deadline - now) / 1000))
    : 0;
  const cooldown = challenge
    ? Math.max(0, Math.ceil((challenge.resendAt - now) / 1000))
    : 0;

  useEffect(() => {
    if (!challenge) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [challenge]);

  function acceptChallenge(data, changes) {
    const time = Date.now();
    setNow(time);
    setChallenge((previous) => ({
      ...data,
      changes: changes ?? previous?.changes,
      deadline: time + data.expiresIn * 1000,
      resendAt: time + data.resendAfter * 1000,
    }));
    setOtp("");
  }

  const changeField = (key) => (event) => {
    const value = event.target.value;
    setFields((previous) => ({ ...previous, [key]: value }));
  };

  async function send(action, payload) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setError("");
    if (action === "resend") setOtp("");
    try {
      const { data } = await api.post(
        "/auth/admin-account/" + purpose + "/" + action,
        payload,
      );
      if (action === "verify") {
        onClose();
        toast.success(
          password ? "Password changed." : "Profile details updated.",
        );
        onSaved(data.data);
      } else {
        acceptChallenge(data.data, payload.changes);
      }
    } catch (failure) {
      const response = failure.response?.data;
      setError(
        response?.code === "ADMIN_SMS_UNAVAILABLE"
          ? "We couldn't confirm the SMS request. Check access to your registered mobile or contact support."
          : response?.message ||
              "The request could not be completed. Please try again.",
      );
    } finally {
      inFlight.current = false;
      setBusy("");
    }
  }

  function submit(event) {
    event.preventDefault();
    if (challenge) {
      if (remaining && /^\d{6}$/.test(otp)) {
        void send("verify", {
          challengeId: challenge.challengeId,
          otp,
          changes: challenge.changes,
        });
      }
      return;
    }
    if (password && fields.newPassword !== fields.confirmPassword) {
      setError("New password and confirmation do not match.");
      return;
    }
    const changes = password
      ? { ...fields }
      : Object.fromEntries(
          Object.entries(fields).filter(
            ([key, value]) => value !== (profile[key] ?? ""),
          ),
        );
    if (!Object.keys(changes).length) {
      setError("Enter a profile change first.");
      return;
    }
    void send("request", { changes });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
    >
      <DialogContent className="admin-glass-card max-h-[85vh] overflow-y-auto sm:max-w-lg p-6">
        <DialogHeader>
          <DialogTitle>
            {password ? "Change password" : "Edit details"}
          </DialogTitle>
          <DialogDescription>
            {masked ? (
              <>
                Verification uses your current registered mobile ending in{" "}
                <strong>{masked}</strong>.
              </>
            ) : (
              "A current registered mobile is required. Contact support if you cannot access it."
            )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" aria-busy={Boolean(busy)}>
          {error && (
            <p
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-rose-800"
            >
              {error}
            </p>
          )}
          {!challenge && (
            <fieldset
              disabled={Boolean(busy)}
              className={password ? "space-y-3" : "grid gap-3 sm:grid-cols-2"}
            >
              {password
                ? passwordFields.map(([key, label, autoComplete]) => (
                    <PasswordField
                      key={key}
                      name={key}
                      label={label}
                      autoComplete={autoComplete}
                      value={fields[key]}
                      onChange={changeField(key)}
                    />
                  ))
                : profileFields.map(([key, label, type, length]) => (
                    <label key={key} className="space-y-1.5">
                      <span className="font-medium">{label}</span>
                      <Input
                        name={key}
                        type={type}
                        maxLength={length}
                        value={fields[key]}
                        onChange={changeField(key)}
                        required={["name", "email", "mobile"].includes(key)}
                      />
                    </label>
                  ))}
            </fieldset>
          )}
          {challenge && (
            <>
              <label className="block space-y-1.5">
                <span className="font-medium">Six-digit verification code</span>
                <Input
                  type="password"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  disabled={!remaining || Boolean(busy)}
                  onChange={(event) =>
                    setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  required
                />
              </label>
              <p className="text-sm text-slate-600">
                {remaining
                  ? "Code expires in " +
                    Math.floor(remaining / 60) +
                    ":" +
                    String(remaining % 60).padStart(2, "0")
                  : "This code has expired. Start again to request a new one."}
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={Boolean(busy) || !remaining || cooldown > 0}
                onClick={() =>
                  void send("resend", { challengeId: challenge.challengeId })
                }
              >
                {busy === "resend"
                  ? "Requesting code…"
                  : cooldown
                    ? "Resend in " + cooldown + "s"
                    : "Resend code"}
              </Button>
            </>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={Boolean(busy)}
              onClick={onClose}
            >
              Cancel
            </Button>
            {challenge && !remaining && (
              <Button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => {
                  setChallenge(null);
                  setOtp("");
                  setError("");
                }}
              >
                Start again
              </Button>
            )}
            {(!challenge || remaining > 0) && (
              <Button
                type="submit"
                disabled={
                  Boolean(busy) || (challenge ? otp.length !== 6 : !masked)
                }
              >
                {busy === "request"
                  ? "Requesting code…"
                  : busy === "verify"
                    ? "Verifying…"
                    : challenge
                      ? "Verify and save"
                      : "Request code"}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
