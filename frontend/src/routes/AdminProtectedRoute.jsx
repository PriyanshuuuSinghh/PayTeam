import { useEffect } from "react";
import { preloadAdminPage } from "../myapp/admin/adminPageLoaders.js";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../myapp/auth/useAuth.js";
import RouteSkeleton from "./RouteSkeleton";

export function AdminProtectedRoute() {
  const location = useLocation();
  const { status, isAdmin, isNormalUser, sessionTag, verifySession } =
    useAuth();
  // Preload static code while a deep link is verifying its session. No
  // financial requests run until the protected page actually mounts.
  useEffect(() => {
    if (location.pathname === "/admin" || location.pathname === "/admin/dashboard") {
      preloadAdminPage("/admin/dashboard");
    }
  }, [location.pathname]);
  if (status === "checking")
    return (
      <RouteSkeleton
        fullPage
        variant="admin"
        message="Verifying admin session..."
      />
    );
  if (status === "unavailable")
    return (
      <section className="p-6" role="alert">
        <p>
          Cannot verify the admin session. Check your connection and try again.
        </p>
        <button className="underline" type="button" onClick={verifySession}>
          Retry
        </button>
      </section>
    );
  if (isAdmin) return <Outlet key={sessionTag} />;
  if (isNormalUser) return <Navigate to="/dashboard" replace />;
  return (
    <Navigate to="/login?session=expired" state={{ from: location }} replace />
  );
}

export default AdminProtectedRoute;
