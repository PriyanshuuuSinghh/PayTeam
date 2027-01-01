import React, { useState, useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { LockKeyhole, Mail, ShieldCheck } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import OtpDialog from "./OtpDialog";
import { toast } from "sonner";
import { ErrorAlert } from "../../components/common/ErrorAlert";
import { parseApiError } from "../../utils/errorHandler";
import {
  requestLoginOtp,
  verifyLoginOtp,
  resendLoginOtp,
} from "../../myapp/auth/authApi.js";
import { preloadCustomerPage } from "../../myapp/customerPageLoaders.js";
import { preloadAdminPage } from "../../myapp/admin/adminPageLoaders.js";
import { useAuth } from "../../myapp/auth/useAuth.js";
import { isAdminRole, isNormalUserRole } from "../../constants/roles";
import { canOpenCustomerDashboard } from "../../myapp/kyc/utils/kycAccess";
import {
  AuthShell,
  AuthHeading,
  AuthField,
  AuthButton,
  AuthSuccess,
} from "./AuthShell";

const schema = z.object({
  email: z.string().trim().min(1, "Please enter your email"),
  password: z.string().min(1, "Please enter your password"),
});
const routeFor = (user) =>
  isAdminRole(user)
    ? "/admin/dashboard"
    : canOpenCustomerDashboard(user)
      ? "/user/dashboard"
      : "/kyc";

export const LoginPage = () => {
  const [isLoading, setIsLoading] = useState(false);
  const [apiError, setApiError] = useState(null);
  const [challenge, setChallenge] = useState(null);
  const [otp, setOtp] = useState("");
  const [remaining, setRemaining] = useState(0);
  const [resendWait, setResendWait] = useState(0);
  const [successRoute, setSuccessRoute] = useState(null);
  const busyRef = useRef(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { user, acceptLogin } = useAuth();
  const {
    register,
    handleSubmit,
    resetField,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      email:
        typeof location.state?.email === "string" ? location.state.email : "",
      password: "",
    },
  });

  useEffect(() => {
    if (
      !challenge &&
      !busyRef.current &&
      (isAdminRole(user) || isNormalUserRole(user))
    ) {
      navigate(routeFor(user), { replace: true });
    }
  }, [challenge, navigate, user]);

  useEffect(() => {
    if (!challenge) return;
    const update = () => {
      setRemaining(
        Math.max(0, Math.ceil((challenge.deadline - Date.now()) / 1000)),
      );
      setResendWait(
        Math.max(0, Math.ceil((challenge.resendAt - Date.now()) / 1000)),
      );
    };
    update();
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [challenge]);

  useEffect(() => {
    if (!successRoute) return;
    const timer = setTimeout(
      () => navigate(successRoute, { replace: true }),
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 850,
    );
    return () => clearTimeout(timer);
  }, [successRoute, navigate]);

  const startChallenge = (data) => {
    const duration = Number(data.expiresIn);
    if (!data.loginToken || !Number.isFinite(duration) || duration <= 0)
      throw new Error("Invalid login challenge");
    setChallenge({
      loginToken: data.loginToken,
      deliveryMode: data.deliveryMode,
      deadline: Date.now() + duration * 1000,
      duration,
      resendAt: Date.now() + 30000,
    });
    setRemaining(duration);
    setResendWait(30);
    setOtp("");
  };
  const completeLogin = async () => {
    const verifiedUser = await acceptLogin();
    if (!isAdminRole(verifiedUser) && !isNormalUserRole(verifiedUser)) {
      throw new Error(
        "Could not verify the authenticated account. Sign in again.",
      );
    }
    if (isAdminRole(verifiedUser)) preloadAdminPage("/admin/dashboard");
    else preloadCustomerPage(routeFor(verifiedUser), { workspace: true });
    toast.success("Signed in successfully.");
    setOtp("");
    setSuccessRoute(routeFor(verifiedUser));
  };
  const reportError = (err) => {
    const parsed = parseApiError(err);
    if (err?.response?.data?.code === "INVALID_LOGIN_OTP")
      parsed.message = err.response.data.message;
    setApiError(parsed);
  };
  const execute = async (action) => {
    if (busyRef.current || successRoute) return;
    busyRef.current = true;
    setIsLoading(true);
    setApiError(null);
    try {
      await action();
    } catch (err) {
      reportError(err);
    } finally {
      busyRef.current = false;
      setIsLoading(false);
    }
  };
  const onSubmit = (data) =>
    execute(async () => {
      const result = await requestLoginOtp({
        identifier: data.email,
        password: data.password,
      });
      resetField("password");
      startChallenge(result);
    });
  const onVerifyOtp = (event) => {
    event.preventDefault();
    if (!challenge || Date.now() >= challenge.deadline || !/^\d{6}$/.test(otp))
      return;
    return execute(async () => {
      await verifyLoginOtp({ loginToken: challenge.loginToken, otp });
      await completeLogin();
    });
  };
  const onResendOtp = () => {
    if (
      !challenge ||
      Date.now() < challenge.resendAt ||
      Date.now() >= challenge.deadline
    )
      return;
    return execute(async () => {
      startChallenge(await resendLoginOtp(challenge.loginToken));
      toast.success("A new OTP has been generated.");
    });
  };
  const onBack = () => {
    if (!busyRef.current && !successRoute) {
      setChallenge(null);
      setOtp("");
      setApiError(null);
    }
  };

  return (
    <AuthShell mode="login" verification={Boolean(challenge)}>
      {successRoute && !challenge ? (
        <AuthSuccess
          title="You're signed in"
          description="Opening your PayTeam account…"
        />
      ) : (
        <>
          <AuthHeading
            title="Welcome back"
            description="Sign in to your PayTeam account."
          />
          <form
            className="pt-form"
            onSubmit={handleSubmit(onSubmit)}
            noValidate
          >
            {!challenge && (
              <ErrorAlert
                error={apiError}
                onDismiss={() => setApiError(null)}
              />
            )}
            <AuthField
              id="login-email"
              label="Email or mobile number"
              icon={Mail}
              registration={register("email")}
              error={errors.email?.message}
              autoComplete="username"
              placeholder="Enter your email or mobile"
              disabled={isLoading || Boolean(challenge)}
            />
            <AuthField
              id="login-password"
              label="Password"
              icon={LockKeyhole}
              registration={register("password")}
              error={errors.password?.message}
              type="password"
              autoComplete="current-password"
              placeholder="Enter your password"
              disabled={isLoading || Boolean(challenge)}
            />
            <div className="pt-row">
              <span>
                <ShieldCheck
                  size={14}
                  style={{ display: "inline", marginRight: 5 }}
                />{" "}
                Secure sign-in
              </span>
              <Link className="pt-link" to="/forgot-password">
                Forgot password?
              </Link>
            </div>
            <AuthButton
              id="login-submit-button"
              busy={isLoading}
              disabled={Boolean(challenge)}
            >
              {isLoading ? "Signing in…" : "Sign in"}
            </AuthButton>
          </form>
          <p className="pt-switch">
            New to PayTeam?{" "}
            <Link to="/register" className="pt-link">
              Create an account
            </Link>
          </p>
        </>
      )}
      {challenge && (
        <OtpDialog
          otp={otp}
          setOtp={setOtp}
          remaining={remaining}
          duration={challenge.duration}
          resendWait={resendWait}
          busy={isLoading}
          error={apiError}
          dismissError={() => setApiError(null)}
          onVerify={onVerifyOtp}
          onResend={onResendOtp}
          onBack={onBack}
          success={Boolean(successRoute)}
          deliveryMode={challenge.deliveryMode}
        />
      )}
    </AuthShell>
  );
};
export default LoginPage;
