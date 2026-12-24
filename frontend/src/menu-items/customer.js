import {
  Bell,
  MessageCircle,
  ChartNoAxesCombined,
  House,
  Grid2X2,
  IdCard,
  Settings,
  UserRound,
  Wallet,
} from "lucide-react";

export const customerLinks = [
  { label: "Dashboard", to: "/user/dashboard", icon: House },
  { label: "Wallet", to: "/user/wallet", icon: Wallet },
  { label: "Services", to: "/user/services", icon: Grid2X2 },
  { label: "Reports", to: "/user/reports", icon: ChartNoAxesCombined },
  { label: "Support", to: "/user/support", icon: MessageCircle },
  { label: "Notifications", to: "/user/notifications", icon: Bell },
  { label: "Profile", to: "/user/profile", icon: UserRound },
  { label: "Settings", to: "/user/settings", icon: Settings },
  { label: "KYC", to: "/kyc", icon: IdCard },
];
