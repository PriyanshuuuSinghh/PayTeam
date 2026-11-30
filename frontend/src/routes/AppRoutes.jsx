import { lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";

// Guards remain eager so server-side session verification starts immediately.
import AdminProtectedRoute from "./AdminProtectedRoute";
import UserProtectedRoute from "./UserProtectedRoute";
import RouteSkeleton from "./RouteSkeleton";

// Split only route boundaries. Keep the existing route paths and guards.
const LoginPage = lazy(() => import("../pages/auth/LoginPage"));
const RegisterPage = lazy(() => import("../pages/auth/RegisterPage"));
const ForgotPasswordPage = lazy(() => import("../pages/auth/ForgotPasswordPage"));
const AdminLayout = lazy(() => import("../layouts/AdminLayout"));
const UserLayout = lazy(() => import("../layouts/UserLayout"));
const UserDashboard = lazy(() => import("../pages/user/UserDashboard"));
const UserProfile = lazy(() => import("../pages/user/UserProfile"));
const UserSettings = lazy(() => import("../pages/user/UserSettings"));
const UserKyc = lazy(() => import("../pages/user/UserKyc"));

function RouteContent({ children, variant = "workspace", fullPage = false }) {
  return <Suspense fallback={<RouteSkeleton variant={variant} fullPage={fullPage} />}>
    {children}
  </Suspense>;
}

export function AppRoutes() {
  return (
    <Routes>
      {/* 1. Public Authentication Entry Points */}
      <Route path="/login" element={<RouteContent variant="auth" fullPage><LoginPage /></RouteContent>} />
      <Route path="/register" element={<RouteContent variant="register" fullPage><RegisterPage /></RouteContent>} />

      {/* Backward-Compatible Login Aliases */}
      <Route path="/login/admin" element={<Navigate to="/login" replace />} />
      <Route path="/login/user" element={<Navigate to="/login" replace />} />
      <Route path="/admin/login" element={<Navigate to="/login" replace />} />

      {/* Password Recovery Routes */}
      <Route path="/forgot-password" element={<RouteContent variant="auth" fullPage><ForgotPasswordPage /></RouteContent>} />
      <Route path="/reset-password" element={<RouteContent variant="auth" fullPage><ForgotPasswordPage /></RouteContent>} />

      <Route element={<UserProtectedRoute />}>
        <Route element={<RouteContent variant="workspace" fullPage><UserLayout /></RouteContent>}>
          <Route path="/kyc" element={<RouteContent variant="kyc"><UserKyc /></RouteContent>} />
          <Route path="/user/kyc/*" element={<RouteContent variant="kyc"><UserKyc /></RouteContent>} />
          <Route path="/user/profile" element={<RouteContent variant="workspace"><UserProfile /></RouteContent>} />
          <Route path="/user/settings" element={<RouteContent variant="workspace"><UserSettings /></RouteContent>} />
          <Route path="/user/dashboard" element={<RouteContent variant="dashboard"><UserDashboard /></RouteContent>} />
          <Route path="/user/*" element={<Navigate to="/user/dashboard" replace />} />
        </Route>
        <Route path="/dashboard" element={<Navigate to="/user/dashboard" replace />} />
      </Route>

      {/* 4. Admin Protected Routes (/admin/*) */}
      <Route element={<AdminProtectedRoute />}>
        <Route path="/admin/*" element={<RouteContent variant="admin" fullPage><AdminLayout /></RouteContent>} />
      </Route>

      {/* Default Fallback */}
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}

export default AppRoutes;
