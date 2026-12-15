import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../myapp/auth/useAuth.js";
import RouteSkeleton from "./RouteSkeleton";
import {
  canOpenCustomerDashboard,
  isCustomerKycPath,
} from "../myapp/kyc/utils/kycAccess";

export function UserProtectedRoute({ requireKyc = true }) {
  const location = useLocation();
  const needsKyc = requireKyc && !isCustomerKycPath(location.pathname);
  const { status, user, sessionTag, isAdmin, isNormalUser, verifySession } =
    useAuth();
  if (status === "checking") {
    return (
      <RouteSkeleton
        fullPage
        variant={needsKyc ? "workspace" : "kyc"}
        message="Verifying session..."
      />
    );
  }
  if (status === "unavailable")
    return (
      <section className="p-6" role="alert">
        <p>
          Unable to confirm your account status. Check your connection and try
          again.
        </p>
        <button className="underline" type="button" onClick={verifySession}>
          Retry
        </button>
      </section>
    );
  if (isAdmin) return <Navigate to="/admin/dashboard" replace />;
  if (!isNormalUser)
    return (
      <Navigate
        to="/login?session=expired"
        state={{ from: location }}
        replace
      />
    );
  if (needsKyc && !canOpenCustomerDashboard(user))
    return <Navigate to="/kyc" replace />;
  return <Outlet key={sessionTag} />;
}

export default UserProtectedRoute;
