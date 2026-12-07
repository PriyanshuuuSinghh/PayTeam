import { ArrowLeftRight, ChartNoAxesCombined, House, IdCard, LayoutGrid, Plus, Settings, UserRound, Users, Wallet, Zap } from "lucide-react";

// The only implemented customer payment capability. Gateway availability is
// resolved by the backend on the Add Money page, never by static service tiles.
export const services = [
  { name: "Add Money", icon: Plus, color: "green", to: "/user/payments/add-money" },
];

export function workspaceLinks(admin, customerDirectory) {
  const base = admin ? "/admin" : "/user";
  const dashboard = base + "/dashboard";
  if (!admin) return [
    { label: "Dashboard", to: dashboard, icon: House },
    { label: "Payments", to: dashboard + "#services", icon: Zap },
    { label: "Transactions", to: dashboard + "#transactions", icon: ArrowLeftRight },
    { label: "Wallet", to: dashboard + "#wallet", icon: Wallet },
    { label: "Profile", to: base + "/profile", icon: UserRound },
    { label: "Settings", to: base + "/settings", icon: Settings },
    { label: "KYC", to: "/kyc", icon: IdCard },
  ];
  return [
    { label: "Dashboard", to: dashboard, icon: House },
    admin ? { label: "Customers", to: customerDirectory || "/admin/users", icon: Users }
      : { label: "Profile", to: base + "/profile", icon: UserRound },
    { label: "Services", to: dashboard + "#services", icon: LayoutGrid },
    { label: "KYC", to: admin ? base + "/kyc" : "/kyc", icon: IdCard },
    admin ? { label: "Reports", to: base + "/reports", icon: ChartNoAxesCombined }
      : { label: "Transactions", to: dashboard + "#transactions", icon: ArrowLeftRight },
    { label: "Settings", to: base + "/settings", icon: Settings },
  ];
}
