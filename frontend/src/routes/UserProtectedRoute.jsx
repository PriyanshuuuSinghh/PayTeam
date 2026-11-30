import React, { useEffect, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { isNormalUserRole, isAdminRole } from "../constants/roles";
import { getCurrentUser } from "../api/auth.api";
import { toast } from "sonner";
import { canOpenCustomerDashboard, isCustomerKycPath } from "../features/kyc/utils/kycAccess";

/**
 * Route Guard for Normal User Routes (/user/*, /kyc)
 *
 * Security model:
 * 1. Must have a valid accessToken.
 * 2. Token validated via GET /api/auth/me (never trusts localStorage role alone).
 * 3. Admin users are redirected to /admin/dashboard.
 * 4. Normal users without valid role are denied.
 * 5. KYC enforcement: if requireKyc=true, redirects to /kyc unless KYC is completed.
 * 6. Blocks content render until verification completes.
 */
export function UserProtectedRoute({ requireKyc = true }) {
  const location = useLocation();
  const needsKyc = requireKyc && !isCustomerKycPath(location.pathname);
  const scope = needsKyc ? "dashboard" : "kyc";
  const [retry, setRetry] = useState(0);

  const [state, setState] = useState({
    status: "verifying", // "verifying" | "authorized" | "unauthorized" | "redirect_admin" | "redirect_kyc"
    redirectTo: null,
    scope: null,
  });

  useEffect(() => {
    let cancelled = false;
    const publish = (next) => { if (!cancelled) setState({ ...next, scope }); };

    async function verify() {
      const token = localStorage.getItem("accessToken");

      if (!token) {
        if (!cancelled) {
          publish({ status: "unauthorized", redirectTo: "/login" });
        }
        return;
      }

      try {
        const res = await getCurrentUser();
        const verifiedUser = res?.data || res;

        if (cancelled || localStorage.getItem("accessToken") !== token) return;
        if (!verifiedUser || !verifiedUser.id) {
          throw new Error("Invalid user response");
        }

        // Update localStorage with authoritative backend data
        const existing = (() => {
          try { return JSON.parse(localStorage.getItem("user") || "{}"); } catch { return {}; }
        })();
        const merged = { ...existing, ...verifiedUser };
        localStorage.setItem("user", JSON.stringify(merged));

        // Admin user attempting to access user routes → redirect to admin
        if (isAdminRole(verifiedUser)) {
          localStorage.setItem("adminUser", JSON.stringify(merged));
          if (!cancelled) {
            publish({ status: "redirect_admin", redirectTo: "/admin/dashboard" });
          }
          return;
        }

        // Clear stale adminUser if a normal user is logged in
        localStorage.removeItem("adminUser");

        // Unrecognized role
        if (!isNormalUserRole(verifiedUser)) {
          if (!cancelled) {
            toast.error("Access Denied: Unrecognized account role.");
            publish({ status: "unauthorized", redirectTo: "/login" });
          }
          return;
        }

        // Use the server-confirmed KYC status, including under-review access.
        window.dispatchEvent(new CustomEvent("payteam:user_updated", { detail: verifiedUser }));
        if (needsKyc && !canOpenCustomerDashboard(verifiedUser)) {
          publish({ status: "redirect_kyc", redirectTo: "/kyc" });
          return;
        }

        if (!cancelled) publish({ status: "authorized", redirectTo: null });
      } catch (err) {
        const status = err?.response?.status;
        if (!cancelled && localStorage.getItem("accessToken") === token) {
          if (status === 401 || status === 403) {
            localStorage.removeItem("accessToken");
            localStorage.removeItem("user");
            localStorage.removeItem("adminUser");
            publish({ status: "unauthorized", redirectTo: "/login?session=expired" });
          } else {
            // A cached profile cannot establish current dashboard eligibility.
            publish({ status: "retry", redirectTo: null });
          }
        }
      }
    }

    verify();
    return () => { cancelled = true; };
  }, [location.pathname, needsKyc, scope, retry]);

  if (state.scope !== scope || state.status === "verifying") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <span className="text-sm text-slate-500">Verifying session…</span>
        </div>
      </div>
    );
  }

  if (state.status === "retry") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 bg-slate-50 text-slate-700">
        <p role="alert">Unable to confirm your account status. Please try again.</p>
        <button type="button" className="rounded-xl bg-blue-600 px-5 py-2.5 text-white" onClick={() => { setState({ status: "verifying", redirectTo: null, scope }); setRetry(value => value + 1); }}>Retry</button>
        <button type="button" onClick={() => { localStorage.removeItem("accessToken"); localStorage.removeItem("user"); localStorage.removeItem("adminUser"); window.location.replace("/login"); }}>Sign out</button>
      </div>
    );
  }

  if (state.status === "redirect_admin") {
    return <Navigate to="/admin/dashboard" replace />;
  }

  if (state.status === "redirect_kyc") {
    return <Navigate to="/kyc" replace />;
  }

  if (state.status !== "authorized") {
    return <Navigate to={state.redirectTo || "/login"} state={{ from: location }} replace />;
  }

  return <Outlet />;
}

export default UserProtectedRoute;
