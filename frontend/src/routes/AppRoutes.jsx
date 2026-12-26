import React, { lazy, Suspense } from "react";
import { Routes, Route, Navigate, useParams, useSearchParams } from "react-router-dom";
import SeamlessBack from "../layout/workspace/SeamlessBack";
import {
  loadAdminAnalytics,
  loadAdminDirectory,
  loadAdminKycReview,
  loadAdminOverview,
  loadAdminSchemeManager,
} from "../myapp/admin/adminPageLoaders";
import { adminNavigationGroups } from "../menu-items/admin.js";
import { customerReportPages } from "../myapp/reports/reportPages";

// Route Guards
import AdminProtectedRoute from "./AdminProtectedRoute";
import UserProtectedRoute from "./UserProtectedRoute";

// Layouts
import RouteSkeleton from "./RouteSkeleton";
const AdminLayout = lazy(() => import("../layout/AdminLayout"));
const UserLayout = lazy(() => import("../layout/UserLayout"));

const AdminOverview = lazy(loadAdminOverview);
const AdminDirectory = lazy(loadAdminDirectory);
const AdminKycReview = lazy(loadAdminKycReview);
const AdminSchemeManager = lazy(loadAdminSchemeManager);
const Analytics = lazy(loadAdminAnalytics);
const AdminReportsPage = lazy(
  () => import("../myapp/admin/components/AdminReportsPage"),
);
const LoginLogsPage = lazy(() => import("../myapp/admin/login-logs/LoginLogsPage"));
const DmtPayoutReconciliationPage = lazy(
  () => import("../myapp/admin/components/DmtPayoutReconciliationPage"),
);
const loadSupportOperations = () => import("../myapp/admin/operations/SupportPage");
const loadSystemOperations = () => import("../myapp/admin/operations/SystemPages");
const RefundsPage = lazy(() => import("../myapp/admin/operations/RefundsPage"));
const ReconciliationPage = lazy(() => import("../myapp/admin/operations/ReconciliationPage"));
const SupportPage = lazy(() => loadSupportOperations().then(m => ({ default: m.SupportPage })));
const CustomerSupportPage = lazy(() => loadSupportOperations().then(m => ({ default: m.CustomerSupportPage })));
const NotificationsPage = lazy(() => loadSystemOperations().then(m => ({ default: m.NotificationsPage })));
const CustomerNotificationsPage = lazy(() => loadSystemOperations().then(m => ({ default: m.CustomerNotificationsPage })));
const AdminSettingsPage = lazy(() => import("../myapp/admin/operations/AdminSettingsPage"));
const UserProfile = lazy(() => import("../pages/user/UserProfile"));
const AdminCustomerProfile = lazy(
  () => import("../myapp/admin/components/AdminCustomerProfile"),
);
const AdminProfile = lazy(() =>
  import("../pages/user/UserProfile").then((module) => ({
    default: module.AdminProfile,
  })),
);
const UserSettings = lazy(() => import("../pages/user/UserSettings"));
const CustomerReportsPage = lazy(
  () => import("../myapp/reports/CustomerReportsPage"),
);
const UserDashboard = lazy(() => import("../pages/user/UserDashboard"));
const CoinsHistoryPage = lazy(() => import("../myapp/coins/CoinsHistoryPage.jsx"));
const CustomerServicesPage = lazy(() => import("../myapp/services/CustomerServicesPage"));
const BbpsPage = lazy(() => import("../myapp/services/bbps/BbpsPage"));
const BbpsInvoicePage = lazy(() => import("../myapp/services/bbps/BbpsInvoicePage"));
const AdminInvoicePage = lazy(() => import("../myapp/admin/components/AdminInvoicePage"));
const AddMoney = lazy(() => import("../myapp/services/add-money/AddMoney"));
const CustomerFinancePage = lazy(
  () => import("../myapp/wallet/CustomerFinancePage"),
);
const DmtPayoutPage = lazy(
  () => import("../myapp/services/payout/DmtPayoutPage"),
);
const DmtPayoutInvoicePage = lazy(
  () => import("../myapp/services/payout/transaction/DmtPayoutInvoicePage"),
);
const UserKyc = lazy(() => import("../pages/user/UserKyc"));
const LoginPage = lazy(() => import("../pages/auth/LoginPage"));
const RegisterPage = lazy(() => import("../pages/auth/RegisterPage"));
const ForgotPasswordPage = lazy(
  () => import("../pages/auth/ForgotPasswordPage"),
);

// Legacy Add Money history links resolve to PG Reports; request IDs still open invoices.
function PaymentRoute() {
  const [params] = useSearchParams();
  if (!params.get("requestId") && params.get("history") === "1")
    return <Navigate to="/user/reports/pg" replace />;
  return <AddMoney />;
}

function AdminKycPage() {
  const [params] = useSearchParams();
  return (
    <AdminKycReview
      key={JSON.stringify([
        params.get("from"),
        params.get("to"),
        params.get("step"),
        params.get("userId"),
      ])}
    />
  );
}

function AdminUserProfile() {
  const { id } = useParams();
  return <AdminCustomerProfile key={id} userId={id} />;
}

function AdminUnavailable({ label }) {
  return (
    <section className="gw-panel space-y-2">
      <h1 className="font-semibold">{label ?? "Admin page not found"}</h1>
      {label ? (
        <p>This module is not yet available in PayTeam.</p>
      ) : (
        <SeamlessBack to="/admin/dashboard" label="Back to dashboard" />
      )}
    </section>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      {/* Public authentication */}
      <Route
        path="/login"
        element={
          <Suspense fallback={<RouteSkeleton fullPage message="Loading sign in…" />}>
            <LoginPage />
          </Suspense>
        }
      />
      <Route
        path="/register"
        element={
          <Suspense fallback={<RouteSkeleton fullPage message="Loading registration…" />}>
            <RegisterPage />
          </Suspense>
        }
      />

      {/* Backward-Compatible Login Aliases */}
      <Route path="/login/admin" element={<Navigate to="/login" replace />} />
      <Route path="/login/user" element={<Navigate to="/login" replace />} />
      <Route path="/admin/login" element={<Navigate to="/login" replace />} />

      {/* Password Recovery Routes */}
      <Route
        path="/forgot-password"
        element={
          <Suspense fallback={<RouteSkeleton fullPage message="Loading password recovery…" />}>
            <ForgotPasswordPage />
          </Suspense>
        }
      />
      <Route
        path="/reset-password"
        element={
          <Suspense fallback={<RouteSkeleton fullPage message="Loading password recovery…" />}>
            <ForgotPasswordPage />
          </Suspense>
        }
      />

      <Route element={<UserProtectedRoute />}>
        <Route
          element={
            <Suspense fallback={<RouteSkeleton fullPage variant="workspace" />}>
              <UserLayout />
            </Suspense>
          }
        >
          <Route
            path="/kyc"
            element={
              <Suspense fallback={<RouteSkeleton variant="kyc" />}>
                <UserKyc />
              </Suspense>
            }
          />
          <Route
            path="/user/kyc/*"
            element={
              <Suspense fallback={<RouteSkeleton variant="kyc" />}>
                <UserKyc />
              </Suspense>
            }
          />
          <Route
            path="/user/profile"
            element={
              <Suspense fallback={<RouteSkeleton message="Loading profile…" />}>
                <UserProfile />
              </Suspense>
            }
          />
          <Route
            path="/user/settings"
            element={
              <Suspense fallback={<RouteSkeleton message="Loading settings…" />}>
                <UserSettings />
              </Suspense>
            }
          />
          <Route
            path="/user/dashboard"
            element={
              <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                <UserDashboard />
              </Suspense>
            }
          />
          <Route
            path="/user/coins"
            element={
              <Suspense fallback={<RouteSkeleton message="Loading Coins history…" />}>
                <CoinsHistoryPage />
              </Suspense>
            }
          />
          <Route
            path="/user/services"
            element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><CustomerServicesPage /></Suspense>}
          />
          <Route
            path="/user/transactions"
            element={<Navigate to="/user/reports" replace />}
          />
          <Route
            path="/user/wallet"
            element={
              <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                <CustomerFinancePage wallet />
              </Suspense>
            }
          />
          {customerReportPages.map(({ key, to }) => (
            <Route
              key={key}
              path={to}
              element={
                <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                  <CustomerReportsPage key={key} report={key} />
                </Suspense>
              }
            />
          ))}
          <Route
            path="/user/payments/add-money"
            element={
              <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                <PaymentRoute />
              </Suspense>
            }
          />
          <Route
            path="/user/payments/bbps"
            element={
              <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                <BbpsPage />
              </Suspense>
            }
          />
          <Route
            path="/user/payments/bbps/invoice"
            element={
              <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                <BbpsInvoicePage />
              </Suspense>
            }
          />
          <Route
            path="/user/payments/dmt"
            element={
              <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                <DmtPayoutPage />
              </Suspense>
            }
          />
          <Route
            path="/user/payments/dmt/invoice"
            element={
              <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                <DmtPayoutInvoicePage />
              </Suspense>
            }
          />
          <Route
            path="/user/payments/transactions"
            element={<Navigate to="/user/reports" replace />}
          />
          <Route
            path="/user/payments/invoice"
            element={
              <Suspense fallback={<RouteSkeleton variant="dashboard" />}>
                <PaymentRoute />
              </Suspense>
            }
          />
          <Route path="/user/support" element={<Suspense fallback={<RouteSkeleton message="Loading support…" />}><CustomerSupportPage /></Suspense>} />
          <Route path="/user/notifications" element={<Suspense fallback={<RouteSkeleton message="Loading notifications…" />}><CustomerNotificationsPage /></Suspense>} />
          <Route
            path="/user/*"
            element={<Navigate to="/user/dashboard" replace />}
          />
        </Route>
        <Route
          path="/dashboard"
          element={<Navigate to="/user/dashboard" replace />}
        />
      </Route>

      {/* Admin routes */}
      <Route element={<AdminProtectedRoute />}>
        <Route
          path="/admin"
          element={
            <Suspense fallback={<RouteSkeleton fullPage variant="admin" />}>
              <AdminLayout />
            </Suspense>
          }
        >
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<AdminOverview />} />
          <Route path="login-logs" element={<LoginLogsPage />} />
          <Route path="activity-logs" element={<LoginLogsPage mode="admin" />} />
          <Route path="reports/invoice" element={<Suspense fallback={<RouteSkeleton />}><AdminInvoicePage /></Suspense>} />
          <Route path="reports" element={<AdminReportsPage report="all" />} />
          <Route path="reports/pg" element={<AdminReportsPage report="pg" />} />
          <Route
            path="reports/payout"
            element={<AdminReportsPage report="payout" />}
          />
          <Route
            path="reports/bbps"
            element={<AdminReportsPage report="bbps" />}
          />
          <Route
            path="reports/offline-credit-card"
            element={<AdminReportsPage report="offline" />}
          />
          <Route path="users" element={<AdminDirectory />} />
          <Route
            path="users/create"
            element={<Navigate to="/admin/users" replace />}
          />
          <Route path="users/:id" element={<AdminUserProfile />} />
          <Route path="profile" element={<AdminProfile />} />
          <Route path="settings" element={<AdminSettingsPage />} />
          <Route path="kyc" element={<AdminKycPage />} />
          <Route path="schemes/*" element={<AdminSchemeManager />} />
          <Route path="analytics" element={<Analytics />} />
          <Route path="wallet" element={<Navigate to="/admin/reports" replace />} />
          <Route path="refunds" element={<RefundsPage />} />
          <Route path="reconciliation" element={<ReconciliationPage />} />
          <Route path="reconciliation/payout" element={<DmtPayoutReconciliationPage />} />
          <Route path="support" element={<SupportPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          {adminNavigationGroups.flatMap((group) =>
            group.items
              .filter((item) => item.unavailable)
              .map((item) => (
                <Route
                  key={item.path}
                  path={item.path}
                  element={<AdminUnavailable label={item.label} />}
                />
              )),
          )}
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
