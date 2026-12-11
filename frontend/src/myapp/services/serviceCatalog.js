import {
  CreditCard,
  Droplet,
  Layers3,
  Radio,
  Smartphone,
  Tv,
  Wallet,
  Wifi,
  Zap,
} from "lucide-react";

export const services = [
  { name: "BBPS", icon: Layers3, color: "violet" },
  { name: "Mobile recharge", icon: Smartphone, color: "green" },
  { name: "DTH", icon: Tv, color: "violet" },
  { name: "Electricity", icon: Zap, color: "amber" },
  { name: "Water", icon: Droplet, color: "aqua" },
  { name: "Broadband", icon: Wifi, color: "aqua" },
  { name: "Wallet", icon: Wallet, color: "green" },
  { name: "Credit card bills", icon: CreditCard, color: "violet" },
  { name: "FASTag", icon: Radio, color: "amber" },
];
