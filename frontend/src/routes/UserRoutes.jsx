/* oxlint-disable react/only-export-components -- AppRoutes consumes these JSX declarations as route configuration. */
import { lazy, Suspense } from "react";
import { Navigate, Route } from "react-router-dom";
import AddMoneyPage from "../pages/user/AddMoneyPage";
import { ADD_MONEY_INVOICE_PATH, CUSTOMER_TRANSACTIONS_PATH } from "../features/payments/paymentPaths";
import RouteSkeleton from "./RouteSkeleton";
import UserProtectedRoute from "./UserProtectedRoute";

const UserLayout = lazy(() => import("../layouts/UserLayout"));
const UserProfile = lazy(() => import("../pages/user/UserProfile"));
const UserSettings = lazy(() => import("../pages/user/UserSettings"));
const UserDashboard = lazy(() => import("../pages/user/UserDashboard"));
const CustomerFinancePage = lazy(() => import("../pages/user/CustomerFinancePage"));
const DmtPayoutPage = lazy(() => import("../pages/user/DmtPayoutPage"));
const DmtPayoutInvoicePage = lazy(() => import("../pages/user/DmtPayoutInvoicePage"));
const TransactionHistoryPage = lazy(() => import("../pages/user/TransactionHistoryPage"));
const UserKyc = lazy(() => import("../pages/user/UserKyc"));

export const userRoutes = (
  <Route element={<UserProtectedRoute />}>
    <Route element={<Suspense fallback={<RouteSkeleton fullPage variant="workspace" />}><UserLayout /></Suspense>}>
      <Route path="/kyc" element={<Suspense fallback={<RouteSkeleton variant="kyc" />}><UserKyc /></Suspense>} />
      <Route path="/user/kyc/*" element={<Suspense fallback={<RouteSkeleton variant="kyc" />}><UserKyc /></Suspense>} />
      <Route path="/user/profile" element={<Suspense fallback={<p role="status">Loading profile…</p>}><UserProfile /></Suspense>} />
      <Route path="/user/settings" element={<Suspense fallback={<p role="status">Loading settings…</p>}><UserSettings /></Suspense>} />
      <Route path="/user/dashboard" element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><UserDashboard /></Suspense>} />
      <Route path={CUSTOMER_TRANSACTIONS_PATH} element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><TransactionHistoryPage /></Suspense>} />
      <Route path="/user/wallet" element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><CustomerFinancePage wallet /></Suspense>} />
      <Route path="/user/payments/add-money" element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><AddMoneyPage /></Suspense>} />
      <Route path="/user/payments/dmt" element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><DmtPayoutPage /></Suspense>} />
      <Route path="/user/payments/dmt/invoice" element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><DmtPayoutInvoicePage /></Suspense>} />
      <Route path={ADD_MONEY_INVOICE_PATH} element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><AddMoneyPage invoiceRoute /></Suspense>} />
      <Route path="/user/payments/transactions" element={<Suspense fallback={<RouteSkeleton variant="dashboard" />}><TransactionHistoryPage legacy /></Suspense>} />
      <Route path="/user/*" element={<Navigate to="/user/dashboard" replace />} />
    </Route>
    <Route path="/dashboard" element={<Navigate to="/user/dashboard" replace />} />
  </Route>
);
