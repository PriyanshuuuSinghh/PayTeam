// Shared lightweight route catalogue: no UI imports in the initial auth bundle.
export const customerReportPages = [
  { key: "all", label: "All Reports", to: "/user/reports" },
  { key: "pg", label: "PG Reports", to: "/user/reports/pg" },
  { key: "payout", label: "Payout Reports", to: "/user/reports/payout" },
  { key: "bbps", label: "BBPS Reports", to: "/user/reports/bbps" },
  {
    key: "offline",
    label: "Offline Credit Card Report",
    to: "/user/reports/offline-credit-card",
  },
];

// Invoice and checkout navigation returns to the matching service report.
export function paymentReportPath(pathname) {
  const path = pathname.toLowerCase().replace(/\/+$/, "");
  if (path === "/user/payments/bbps/invoice") return "/user/reports/bbps";
  if (path === "/user/payments/dmt/invoice") return "/user/reports/payout";
  return "/user/reports/pg";
}
