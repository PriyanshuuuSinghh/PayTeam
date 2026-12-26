// The same import functions are used by React.lazy and intent preloading.
// Only code is warmed here; authenticated data still uses protected reads.
export const loadUserLayout = () => import("../layout/UserLayout");
export const loadUserDashboard = () => import("../pages/user/UserDashboard");
export const loadUserWallet = () => import("./wallet/CustomerFinancePage");
export const loadUserServices = () => import("./services/CustomerServicesPage");
export const loadUserReports = () => import("./reports/CustomerReportsPage");
export const loadUserProfile = () => import("../pages/user/UserProfile");
export const loadUserSettings = () => import("../pages/user/UserSettings");
export const loadUserKyc = () => import("../pages/user/UserKyc");
export const loadAddMoney = () => import("./services/add-money/AddMoney");
export const loadBbps = () => import("./services/bbps/BbpsPage");
export const loadDmt = () => import("./services/payout/DmtPayoutPage");
export const loadSupportOperations = () => import("./admin/operations/SupportPage");
export const loadSystemOperations = () => import("./admin/operations/SystemPages");

const exact = {
  "/user/dashboard": loadUserDashboard,
  "/user/wallet": loadUserWallet,
  "/user/services": loadUserServices,
  "/user/profile": loadUserProfile,
  "/user/settings": loadUserSettings,
  "/kyc": loadUserKyc,
  "/user/payments/add-money": loadAddMoney,
  "/user/payments/bbps": loadBbps,
  "/user/payments/dmt": loadDmt,
  "/user/support": loadSupportOperations,
  "/user/notifications": loadSystemOperations,
};

export function preloadCustomerPage(path, { workspace = false } = {}) {
  if (typeof navigator !== "undefined" && navigator.connection?.saveData) return;
  const normalized = path.split(/[?#]/, 1)[0].replace(/\/+$/, "");
  const load = normalized === "/user/reports" || normalized.startsWith("/user/reports/")
    ? loadUserReports
    : normalized === "/user/kyc" || normalized.startsWith("/user/kyc/")
      ? loadUserKyc : exact[normalized];
  if (workspace) void loadUserLayout().catch(() => {});
  if (typeof load === "function") void load().catch(() => {});
}
