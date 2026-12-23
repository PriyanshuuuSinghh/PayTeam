import {
  ArrowLeftRight,
  Bell,
  MessageCircle,
  ChartNoAxesCombined,
  House,
  IdCard,
  Settings,
  UserRound,
  Wallet,
} from "lucide-react";

export const customerLinks = [
  { label: "Dashboard", to: "/user/dashboard", icon: House },
  { label: "Transactions", to: "/user/transactions", icon: ArrowLeftRight },
  { label: "Wallet", to: "/user/wallet", icon: Wallet },
  { label: "Reports", to: "/user/reports", icon: ChartNoAxesCombined },
  { label: "Support", to: "/user/support", icon: MessageCircle },
  { label: "Notifications", to: "/user/notifications", icon: Bell },
  { label: "Profile", to: "/user/profile", icon: UserRound },
  { label: "Settings", to: "/user/settings", icon: Settings },
  { label: "KYC", to: "/kyc", icon: IdCard },
];
