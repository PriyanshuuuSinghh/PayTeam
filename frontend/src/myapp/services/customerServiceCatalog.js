import { Plus, ArrowUpRight, CreditCard } from "lucide-react";
import { services } from "./serviceCatalog.js";

export const paymentServices = [
  { key: "addMoney", name: "Add Money", group: "money", keywords: ["wallet top up", "deposit"], icon: Plus, color: "aqua", to: "/user/payments/add-money" },
  { key: "payout", name: "Bank Transfer", group: "money", keywords: ["payout", "dmt", "send money"], icon: ArrowUpRight, color: "green", to: "/user/payments/dmt" },
  { key: "bbps", name: "Credit Card Bills", group: "bills", keywords: ["bbps", "credit card payment"], icon: CreditCard, color: "violet", to: "/user/payments/bbps" },
];

export const customerServiceCatalog = [
  ...paymentServices,
  ...services.filter(({ name }) => name !== "BBPS").map(({ name, icon, color }) => ({
    key: name,
    name,
    icon,
    color,
    group: name === "Wallet" ? "money" : "bills",
    ...(name === "Wallet" ? { to: "/user/wallet", workspaceShortcut: true } : {}),
  })),
];

export function eligiblePaymentServices(available, approved) {
  return approved ? paymentServices.filter(({ key }) => available?.[key] === true) : [];
}

export function serviceTileId({ key, name }) {
  return "service-" + (key === "bbps" ? "BBPS" : key === "payout" ? "Payout" : name);
}

export function isCatalogServiceAvailable(service, available, approved) {
  return Boolean(approved && service.to && (service.workspaceShortcut || available?.[service.key] === true));
}

export const customerServiceGroups = [
  { key: "money", title: "Money & Transfers" },
  { key: "bills", title: "Bills & Recharges" },
];

export function matchesService(service, query) {
  const term = query.trim().toLowerCase();
  return [service.name, ...(service.keywords ?? [])].some(value => value.toLowerCase().includes(term));
}

export function directoryServiceStatus(service, { available, approved, verificationPending, verificationFailed, availabilityStatus, serviceStates }) {
  if (!service.to) return "unavailable";
  if (!approved) return verificationFailed ? "error" : verificationPending ? "checking" : "kyc";
  if (service.workspaceShortcut) return "shortcut";
  if (availabilityStatus === "kyc") return "kyc";
  if (availabilityStatus === "error" || serviceStates?.[service.key] === "error") return "error";
  if (["idle", "loading"].includes(availabilityStatus)) return "checking";
  return isCatalogServiceAvailable(service, available, approved) ? "available" : "unavailable";
}

export const serviceStatusLabels = {
  available: "Available", shortcut: "View balance", checking: "Checking availability",
  unavailable: "Unavailable", error: "Temporarily unavailable", kyc: "KYC required",
};
