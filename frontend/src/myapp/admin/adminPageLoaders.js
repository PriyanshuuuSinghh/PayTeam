export const loadAdminKycReview = () => import("./components/AdminKycReview");
export const loadAdminSchemeManager = () => import("./components/AdminSchemeManager");
export const loadAddSchemeServiceModal = () => import("./modals/AddSchemeServiceModal");
export const loadAdminUserTable = () =>
  import("./components/AdminUserTable").then((module) => ({ default: module.AdminUserTable }));
export const loadAdminDirectory = () => import("../../pages/dashboard/AdminDashboardPage");
export const loadAdminOverview = () => import("./components/AdminOverviewPage");
export const loadAdminAnalytics = () => import("./components/Analytics");
export const loadAdminWallet = () => import("./components/AdminWalletManagement");
export const loadDmtPayoutReconciliation = () => import("./components/DmtPayoutReconciliationPage");

export function preloadAdminPage(path) {
  const load =
    path === "/admin/kyc"
      ? loadAdminKycReview
      : path === "/admin/users"
        ? loadAdminDirectory
        : path === "/admin/schemes"
          ? loadAdminSchemeManager
          : path === "/admin/dashboard" || path === "/admin/reports"
            ? loadAdminOverview
            : path === "/admin/analytics"
              ? loadAdminAnalytics
              : path === "/admin/wallet"
                ? loadAdminWallet
                : path === "/admin/reconciliation"
                  ? loadDmtPayoutReconciliation
                  : null;
  // React.lazy still handles errors on actual navigation.
  load?.().catch(() => {});
}
