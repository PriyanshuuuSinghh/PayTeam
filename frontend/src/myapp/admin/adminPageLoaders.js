export const loadAdminKycReview = () => import("./components/AdminKycReview");
export const loadAdminSchemeManager = () =>
  import("../schemes/AdminSchemeManager");
export const loadAdminUserTable = () =>
  import("./components/AdminUserTable").then((module) => ({
    default: module.AdminUserTable,
  }));
export const loadAdminDirectory = () =>
  import("../../pages/dashboard/AdminDashboardPage");
export const loadAdminOverview = () =>
  import("./components/OperationsOverview").then(({ OperationsOverview }) => ({
    default: OperationsOverview,
  }));
export const loadAdminAnalytics = () => import("./components/Analytics");
export const loadDmtPayoutReconciliation = () =>
  import("./components/DmtPayoutReconciliationPage");

export function preloadAdminPage(path) {
  const load =
    path === "/admin/kyc"
      ? loadAdminKycReview
      : path === "/admin/users"
        ? loadAdminDirectory
        : path === "/admin/schemes"
          ? loadAdminSchemeManager
          : path === "/admin/dashboard"
            ? loadAdminOverview
            : path === "/admin/analytics"
              ? loadAdminAnalytics
              : path === "/admin/reconciliation"
                ? loadDmtPayoutReconciliation
                : null;
  // React.lazy still handles errors on actual navigation.
  load?.().catch(() => {});
}
