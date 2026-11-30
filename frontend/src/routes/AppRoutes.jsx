import React, { lazy, Suspense } from "react";
import { Routes, Route, Navigate, Link, useParams, useSearchParams } from "react-router-dom";
import { loadAdminDirectory, loadAdminKycReview, loadAdminOverview, loadAdminSchemeManager } from "../features/admin/adminPageLoaders";
import { adminNavigationGroups } from "../features/admin/adminNavigation";

// Auth Pages
import LoginPage from "../pages/auth/LoginPage";
import RegisterPage from "../pages/auth/RegisterPage";
import ForgotPasswordPage from "../pages/auth/ForgotPasswordPage";

// Route Guards
import AdminProtectedRoute from "./AdminProtectedRoute";
import UserProtectedRoute from "./UserProtectedRoute";

// Layouts
import AdminLayout from "../layouts/AdminLayout";
import UserLayout from "../layouts/UserLayout";

// Normal User Pages
import UserDashboard from "../pages/user/UserDashboard";
import UserKyc from "../pages/user/UserKyc";

const AdminOverview = lazy(loadAdminOverview);
const AdminDirectory = lazy(loadAdminDirectory);
const AdminKycReview = lazy(loadAdminKycReview);
const AdminSchemeManager = lazy(loadAdminSchemeManager);
const UserProfile = lazy(() => import("../pages/user/UserProfile"));
const AdminProfile = lazy(() => import("../pages/user/UserProfile").then(module => ({ default: module.AdminProfile })));
const UserSettings = lazy(() => import("../pages/user/UserSettings"));

function AdminKycPage() {
  const [params] = useSearchParams();
  return <AdminKycReview key={JSON.stringify([params.get("from"), params.get("to"), params.get("step")])} />;
}

function AdminUserProfile() {
  const { id } = useParams();
  return <AdminProfile key={id} targetUserId={id} />;
}

function AdminUnavailable({ label }) {
  return <section className="gw-panel space-y-2">
    <h1 className="font-semibold">{label ?? "Admin page not found"}</h1>
    {label ? <p>This module is not yet available in PayTeam.</p> : <Link className="gw-chip" to="/admin/dashboard">Back to dashboard</Link>}
  </section>;
}

export function AppRoutes() {
  return (
    <Routes>
      {/* 1. Public Authentication Entry Points */}
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />

      {/* Backward-Compatible Login Aliases */}
      <Route path="/login/admin" element={<Navigate to="/login" replace />} />
      <Route path="/login/user" element={<Navigate to="/login" replace />} />
      <Route path="/admin/login" element={<Navigate to="/login" replace />} />

      {/* Password Recovery Routes */}
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ForgotPasswordPage />} />

      <Route element={<UserProtectedRoute />}>
        <Route element={<UserLayout />}>
          <Route path="/kyc" element={<UserKyc />} />
          <Route path="/user/kyc/*" element={<UserKyc />} />
          <Route path="/user/profile" element={<Suspense fallback={<p role="status">Loading profile…</p>}><UserProfile /></Suspense>} />
          <Route path="/user/settings" element={<Suspense fallback={<p role="status">Loading settings…</p>}><UserSettings /></Suspense>} />
          <Route path="/user/dashboard" element={<UserDashboard />} />
          <Route path="/user/*" element={<Navigate to="/user/dashboard" replace />} />
        </Route>
        <Route path="/dashboard" element={<Navigate to="/user/dashboard" replace />} />
      </Route>

      {/* 4. Admin Protected Routes (/admin/*) */}
      <Route element={<AdminProtectedRoute />}>
        <Route path="/admin" element={<AdminLayout />}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<AdminOverview />} />
          <Route path="reports" element={<AdminOverview reports />} />
          <Route path="users" element={<AdminDirectory />} />
          <Route path="users/create" element={<Navigate to="/admin/users" replace />} />
          <Route path="users/:id" element={<AdminUserProfile />} />
          <Route path="profile" element={<AdminProfile />} />
          <Route path="settings" element={<UserSettings />} />
          <Route path="kyc" element={<AdminKycPage />} />
          <Route path="schemes/*" element={<AdminSchemeManager />} />
          {adminNavigationGroups.flatMap(group => group.items.filter(item => item.unavailable).map(item =>
            <Route key={item.path} path={item.path} element={<AdminUnavailable label={item.label} />} />))}
          <Route path="*" element={<AdminUnavailable />} />
        </Route>
      </Route>

      {/* Default Fallback */}
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}

export default AppRoutes;
