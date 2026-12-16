import {
  Bell,
  ChartNoAxesColumnIncreasing,
  ClipboardList,
  LayoutGrid,
  FileText,
  MessageCircle,
  RotateCcw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SquarePlus,
  Users,
  Wallet,
} from "lucide-react";
export const adminNavigationGroups = [
  {
    items: [
      { label: "Dashboard", icon: LayoutGrid, path: "/admin/dashboard" },
      {
        label: "Analytics",
        icon: ChartNoAxesColumnIncreasing,
        path: "/admin/analytics",
      },
    ],
  },
  {
    label: "Customer Management",
    items: [
      { label: "Customers", icon: Users, path: "/admin/users" },
      { label: "KYC Management", icon: ShieldCheck, path: "/admin/kyc" },
    ],
  },
  {
    label: "Financial Operations",
    items: [
      {
        label: "Reports",
        icon: FileText,
        path: "/admin/reports",
        children: [
          { label: "All Reports", path: "/admin/reports" },
          { label: "PG Reports", path: "/admin/reports/pg" },
          { label: "Payout Reports", path: "/admin/reports/payout" },
          { label: "BBPS Reports", path: "/admin/reports/bbps" },
          {
            label: "Offline Credit Card Report",
            path: "/admin/reports/offline-credit-card",
          },
        ],
      },
      { label: "Wallet Management", icon: Wallet, path: "/admin/wallet" },
      {
        label: "Withdrawals",
        icon: SquarePlus,
        path: "/admin/withdrawals",
        unavailable: true,
      },
      {
        label: "Refunds",
        icon: RotateCcw,
        path: "/admin/refunds",
        unavailable: true,
      },
      {
        label: "Reconciliation",
        icon: ClipboardList,
        path: "/admin/reconciliation",
      },
    ],
  },
  {
    label: "Business Management",
    items: [
      { label: "Scheme Manager", icon: Settings, path: "/admin/schemes" },
      {
        label: "Support & Complaints",
        icon: MessageCircle,
        path: "/admin/support",
        unavailable: true,
      },
    ],
  },
  {
    label: "System",
    items: [
      { label: "Login Logs", icon: ShieldCheck, path: "/admin/login-logs" },
      { label: "Admin Activity Logs", icon: ClipboardList, path: "/admin/activity-logs" },
      {
        label: "Notifications",
        icon: Bell,
        path: "/admin/notifications",
        unavailable: true,
      },
      {
        label: "Risk & Fraud",
        icon: ShieldAlert,
        path: "/admin/risk",
        unavailable: true,
      },
      {
        label: "Admin & Roles",
        icon: Users,
        path: "/admin/roles",
        unavailable: true,
      },
      { label: "Settings", icon: Settings, path: "/admin/settings" },
    ],
  },
];

const unavailableModules = [
  ...adminNavigationGroups.flatMap(({ items }) =>
    items.filter((item) => item.unavailable),
  ),
];

export function getUnavailableAdminModule(pathname) {
  const normalizedPath = pathname.toLowerCase().replace(/\/+$/, "");
  return unavailableModules.find(({ path }) => path === normalizedPath);
}
