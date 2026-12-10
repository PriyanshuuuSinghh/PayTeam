/* oxlint-disable react/only-export-components -- AppRoutes consumes these JSX declarations as route configuration. */
import { lazy, Suspense } from "react";
import { Link, Navigate, Route } from "react-router-dom";
import { adminNavigationGroups } from "../features/admin/adminNavigation";
import {
  loadAdminAnalytics,
  loadAdminDirectory,
  loadAdminKycReview,
  loadAdminOverview,
  loadAdminSchemeManager,
  loadAdminWallet,
  loadDmtPayoutReconciliation,
} from "./adminPageLoaders";
import AdminProtectedRoute from "./AdminProtectedRoute";
import RouteSkeleton from "./RouteSkeleton";

const AdminLayout = lazy(() => import("../layouts/AdminLayout"));
const AdminOverview = lazy(loadAdminOverview);
const AdminDirectory = lazy(loadAdminDirectory);
const AdminKycPage = lazy(loadAdminKycReview);
const AdminSchemeManager = lazy(loadAdminSchemeManager);
const Analytics = lazy(loadAdminAnalytics);
const AdminWallet = lazy(loadAdminWallet);
const AdminReportsPage = lazy(() => import("../pages/admin/AdminReportsPage"));
const DmtPayoutReconciliationPage = lazy(loadDmtPayoutReconciliation);
const AdminUserProfile = lazy(() => import("../pages/admin/AdminUserProfile"));
const AdminProfile = lazy(() => import("../pages/admin/AdminProfilePage"));
const UserSettings = lazy(() => import("../pages/user/UserSettings"));

function AdminUnavailable({ label }) {
  return <section className="gw-panel space-y-2">
    <h1 className="font-semibold">{label ?? "Admin page not found"}</h1>
    {label ? <p>This module is not yet available in PayTeam.</p> : <Link className="gw-chip" to="/admin/dashboard">Back to dashboard</Link>}
  </section>;
}

export const adminRoutes = (
  <Route element={<AdminProtectedRoute />}>
    <Route path="/admin" element={<Suspense fallback={<RouteSkeleton fullPage variant="admin" />}><AdminLayout /></Suspense>}>
      <Route index element={<Navigate to="dashboard" replace />} />
      <Route path="dashboard" element={<AdminOverview />} />
      <Route path="reports" element={<AdminReportsPage report="all" />} />
      <Route path="reports/pg" element={<AdminReportsPage report="pg" />} />
      <Route path="reports/payout" element={<AdminReportsPage report="payout" />} />
      <Route path="reports/bbps" element={<AdminReportsPage report="bbps" />} />
      <Route path="reports/offline-credit-card" element={<AdminReportsPage report="offline" />} />
      <Route path="users" element={<AdminDirectory />} />
      <Route path="users/create" element={<Navigate to="/admin/users" replace />} />
      <Route path="users/:id" element={<AdminUserProfile />} />
      <Route path="profile" element={<AdminProfile />} />
      <Route path="settings" element={<UserSettings />} />
      <Route path="kyc" element={<AdminKycPage />} />
      <Route path="schemes/*" element={<AdminSchemeManager />} />
      <Route path="analytics" element={<Analytics />} />
      <Route path="wallet" element={<AdminWallet />} />
      <Route path="reconciliation" element={<DmtPayoutReconciliationPage />} />
      {adminNavigationGroups.flatMap(group => group.items.filter(item => item.unavailable).map(item =>
        <Route key={item.path} path={item.path} element={<AdminUnavailable label={item.label} />} />))}
      <Route path="*" element={<AdminUnavailable />} />
    </Route>
  </Route>
);
