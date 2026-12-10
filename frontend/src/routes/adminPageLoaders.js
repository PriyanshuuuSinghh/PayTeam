export const loadAdminKycReview = () => import("../pages/admin/AdminKycPage");
export const loadAdminSchemeManager = () => import("../pages/admin/AdminSchemePage");
export const loadAdminDirectory = () => import("../pages/admin/AdminDirectoryPage");
export const loadAdminOverview = () => import("../pages/admin/AdminOverviewPage");
export const loadAdminAnalytics = () => import("../pages/admin/AdminAnalyticsPage");
export const loadAdminWallet = () => import("../pages/admin/AdminWalletPage");
export const loadDmtPayoutReconciliation = () => import("../pages/admin/DmtPayoutReconciliationPage");

export function preloadAdminPage(path) {
  const load = path === "/admin/kyc" ? loadAdminKycReview :
    path === "/admin/users" ? loadAdminDirectory : path === "/admin/schemes" ? loadAdminSchemeManager :
      path === "/admin/dashboard" || path === "/admin/reports" ? loadAdminOverview :
        path === "/admin/analytics" ? loadAdminAnalytics : path === "/admin/wallet" ? loadAdminWallet :
          path === "/admin/reconciliation" ? loadDmtPayoutReconciliation : null;
  // React.lazy still handles errors on actual navigation.
  load?.().catch(() => {});
}
