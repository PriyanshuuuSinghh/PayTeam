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
